import axios, { AxiosError } from 'axios';
import dotenv from 'dotenv';
dotenv.config();

// Access tokens last 60 days, the refresh token about a year. When the refresh token and the app
// credentials are set, each run trades them for a fresh access token, so nothing has to be written
// back to GitHub. LinkedIn does not extend the refresh token's year: that one is renewed by hand.
let renewal: Promise<string | undefined> | undefined;

function canRenew(): boolean {
  const { LINKEDIN_REFRESH_TOKEN, LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET } = process.env;
  return Boolean(LINKEDIN_REFRESH_TOKEN && LINKEDIN_CLIENT_ID && LINKEDIN_CLIENT_SECRET);
}

// Resolves to undefined if renewal is not configured or LinkedIn refuses it.
export function renewAccessToken(): Promise<string | undefined> {
  if (!canRenew()) return Promise.resolve(undefined);
  renewal ??= axios
    .post(
      'https://www.linkedin.com/oauth/v2/accessToken',
      new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: process.env.LINKEDIN_REFRESH_TOKEN!.trim(),
        client_id: process.env.LINKEDIN_CLIENT_ID!.trim(),
        client_secret: process.env.LINKEDIN_CLIENT_SECRET!.trim(),
      }).toString(),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 15000 }
    )
    .then(res => {
      console.log('🔑 LinkedIn token renewed');
      return res.data.access_token as string;
    })
    .catch((err: AxiosError) => {
      // Never log the error object: its request body holds the client secret.
      console.warn(`⚠️ LinkedIn token renewal failed (${err.response?.status ?? err.code}): ${JSON.stringify(err.response?.data ?? err.message)}`);
      return undefined;
    });
  return renewal;
}

export async function checkLinkedInTokenExpiry(sendWarning: (msg: string) => Promise<void>): Promise<void> {
  const renewed = Boolean(await renewAccessToken());
  if (canRenew() && !renewed) {
    await sendWarning('⚠️ LinkedIn automatic token renewal failed. Using the stored access token until it expires.');
  }

  // While renewal works, the date that matters is the refresh token's.
  const name = renewed ? 'refresh token' : 'token';
  const expiresAt = renewed
    ? process.env.LINKEDIN_REFRESH_TOKEN_EXPIRES_AT
    : process.env.LINKEDIN_TOKEN_EXPIRES_AT;
  if (!expiresAt) return;

  const raw = expiresAt.trim().split(' ')[0];
  const asNumber = Number(raw);
  const expiryDate = !isNaN(asNumber) && asNumber > 1e9
    ? new Date(asNumber * 1000)
    : new Date(raw);

  const daysLeft = Math.floor((expiryDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24));

  if (daysLeft <= (renewed ? 30 : 7)) {
    const warning = `⚠️ LinkedIn ${name} expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}. Refresh it at linkedin.com/developers`;
    console.warn(warning);
    await sendWarning(warning);
  }
}

// Returns the new post's URN (urn:li:share:… / urn:li:ugcPost:…) so callers can archive it.
// The token only has w_member_social, so ADIRA cannot read stats back — the URN is what lets a
// LinkedIn analytics export be joined to the exact text, shape and audience that produced it.
export async function postToLinkedIn(text: string, imageBuffer?: Buffer): Promise<string | undefined> {
  const token     = (await renewAccessToken()) ?? process.env.LINKEDIN_ACCESS_TOKEN!;
  const personId  = process.env.LINKEDIN_PERSON_ID!;

  if (!personId) {
    throw new Error('LINKEDIN_PERSON_ID not set. Run the token refresh flow to get it.');
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'X-Restli-Protocol-Version': '2.0.0',
  };

  try {
    let assetUrn: string | undefined;

    // If there's an image, we do the 3-step upload process
    if (imageBuffer) {
      console.log('🖼️ Registering image upload with LinkedIn...');
      
      // Step 1: Register Upload
      const registerRes = await axios.post(
        'https://api.linkedin.com/v2/assets?action=registerUpload',
        {
          registerUploadRequest: {
            recipes: ['urn:li:digitalmediaRecipe:feedshare-image'],
            owner: `urn:li:person:${personId}`,
            serviceRelationships: [
              {
                relationshipType: 'OWNER',
                identifier: 'urn:li:userGeneratedContent',
              },
            ],
          },
        },
        { headers }
      );

      assetUrn = registerRes.data.value.asset;
      const uploadUrl = registerRes.data.value.uploadMechanism['com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest'].uploadUrl;

      // Step 2: Upload Binary
      console.log('⬆️ Uploading image binary to LinkedIn...');
      await axios.put(uploadUrl, imageBuffer, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream'
        }
      });
      console.log('✅ Image uploaded successfully to LinkedIn.');
    }

    // Step 3: Create the UGC Post
    const shareContent: any = {
      shareCommentary: { text },
      shareMediaCategory: assetUrn ? 'IMAGE' : 'NONE',
    };

    if (assetUrn) {
      shareContent.media = [
        {
          status: 'READY',
          media: assetUrn,
        },
      ];
    }

    const postRes = await axios.post(
      'https://api.linkedin.com/v2/ugcPosts',
      {
        author: `urn:li:person:${personId}`,
        lifecycleState: 'PUBLISHED',
        specificContent: {
          'com.linkedin.ugc.ShareContent': shareContent,
        },
        visibility: {
          'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC',
        },
      },
      { headers }
    );
    const postUrn: string | undefined = postRes.headers['x-restli-id'] ?? postRes.data?.id;
    console.log(`✅ Posted to LinkedIn (personal profile: Sivaji Raja)${postUrn ? ` — ${postUrn}` : ''}`);

    // NO LINK — not in the body, and not in the first comment either.
    //
    // This used to auto-comment "More at https://cinegrok.in" on every post. That was the
    // standard workaround for LinkedIn down-ranking outbound links in the body, and it no
    // longer works: the first-comment trick is detected and carries the same penalty. So the
    // post paid the cost of a link while ADIRA's own prompt was being told links were banned.
    //
    // cinegrok.in belongs in the profile, not the post. The post earns attention; the profile
    // is what converts it. Removed 2026-08-09.
    return postUrn;
  } catch (err: unknown) {
    const axiosErr = err as AxiosError;
    if (axiosErr.response?.status === 401) {
      throw new Error('LinkedIn token expired. Regenerate at linkedin.com/developers');
    }
    throw err;
  }
}
