# The relay (for the Hoopla import)

Hoopla's servers only answer requests from Hoopla's own website, so Bedside sends them
through a tiny free relay you run on Cloudflare. It stores nothing, and it refuses
requests from any site except yours. It's the same relay Earshot uses for Pocket Casts.

## Already set one up for Earshot?

Update its code so it knows about Hoopla (Pocket Casts keeps working):

1. Go to **https://dash.cloudflare.com** → **Compute (Workers)** → **Workers & Pages** and open your relay worker.
2. Click **Edit code**, delete everything, and paste in [`relay/worker.js`](relay/worker.js) from this repo.
3. Click **Deploy**.
4. In Bedside: **Year** tab → **Hoopla** → paste the same relay address you use in Earshot.

## Setting one up from scratch

1. Make a free account at **https://dash.cloudflare.com/sign-up**.
2. **Compute (Workers)** → **Workers & Pages** → **Create** → **Create Worker**. Name it (e.g. `library-relay`) and click **Deploy**.
3. Click **Edit code**, delete everything, paste in [`relay/worker.js`](relay/worker.js), and **Deploy** again.
4. Copy the worker's address (like `https://library-relay.YOURNAME.workers.dev`).
5. In Bedside: **Year** tab → **Hoopla** → paste it into **Relay address**.

Using Bedside on more than one phone? Each phone can use the same relay address.
