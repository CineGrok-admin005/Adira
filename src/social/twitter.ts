import { TwitterApi } from 'twitter-api-v2';
import dotenv from 'dotenv';
dotenv.config();

// Built on first use, never at import. `new TwitterApi()` throws "Invalid consumer tokens"
// when the keys are absent, and index.ts imports this module unconditionally — so a
// module-level client crashed every entrypoint whose workflow omits the TWITTER_* secrets.
// That is exactly how the Explainer failed on every single run from 2026-08-09 onward:
// the throw happened during import, before runExplainerAgent's try/catch existed, so
// notifyFailure never fired and the only trace was a red run nobody was watching.
let client: TwitterApi | null = null;

function getClient(): TwitterApi {
  if (!client) {
    client = new TwitterApi({
      appKey: process.env.TWITTER_API_KEY!,
      appSecret: process.env.TWITTER_API_SECRET!,
      accessToken: process.env.TWITTER_ACCESS_TOKEN!,
      accessSecret: process.env.TWITTER_ACCESS_SECRET!,
    });
  }
  return client;
}

export async function postToTwitter(text: string): Promise<void> {
  if (process.env.TWITTER_ENABLED !== 'true') {
    console.log('⏭️  Twitter posting skipped (TWITTER_ENABLED=false) — copy from Telegram draft to post manually.');
    return;
  }

  await getClient().readWrite.v2.tweet(text);
  console.log('✅ Posted to Twitter/X');
}
