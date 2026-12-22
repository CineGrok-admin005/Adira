// Proves that renewal works with the current secrets. Publishes nothing.
import axios from 'axios';
import { renewAccessToken } from '../social/linkedin';

async function main(): Promise<void> {
  const token = await renewAccessToken();
  if (!token) throw new Error('No renewed token: a LinkedIn secret is missing or LinkedIn refused it.');

  const { data } = await axios.get('https://api.linkedin.com/v2/userinfo', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (data.sub !== process.env.LINKEDIN_PERSON_ID) throw new Error('Token does not match LINKEDIN_PERSON_ID.');
  console.log('✅ Renewed token accepted by LinkedIn for the expected account. Nothing was posted.');
}

main().catch((err: Error) => {
  console.error(`❌ ${err.message}`);
  process.exit(1);
});
