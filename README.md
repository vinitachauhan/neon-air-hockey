# Neon Air Hockey 4P

2 vs 2 online air hockey. Everyone plays from their own phone. The first team to score 7 goals wins.

## On the same Wi-Fi / hotspot

```
npm install
npm start
```

Requires [Node.js](https://nodejs.org) 22 or newer. The terminal prints a link like `http://192.168.x.x:5000`. Everyone opens it in their phone's browser.
If the page does not open, allow Node.js on Private networks in Windows Firewall.

This way the game runs in the browser. Installing it as a real app requires HTTPS (see below).

## Over the internet + app install (Render)

All settings are in [render.yaml](render.yaml).

1. Push this folder to a GitHub repo.
2. Log in to [dashboard.render.com](https://dashboard.render.com) with GitHub.
3. Click **New > Blueprint**, then **Connect** next to this repo.
4. Enter a Blueprint name, choose the branch and click **Deploy Blueprint**.
5. When the deploy finishes, open the `https://...onrender.com` link on your phone.
   - Android Chrome: the **📲 Install** button, or menu ⋮ > Install app
   - iPhone Safari: Share > Add to Home Screen

Free plan limits:

- The server goes to sleep after 15 minutes without players. Waking it up takes about 1 minute.
- It only has 0.1 CPU core, so the game may lag with 4 players. If it does, choose a bigger plan on Render.
- It includes 5 GB of data per month. One room with 4 players uses about 0.27 GB per hour, so that is roughly 18 hours of play.

## Vercel

Live at https://neon-air-hockey-brown.vercel.app. Settings are in [vercel.json](vercel.json), and `vercel deploy --prod` publishes a new version.

Vercel closes every connection after 5 minutes on the free plan. Players reconnect in about a second, but usually on a new server instance, so the score restarts from 0:0. Players who joined at different times can end up in separate copies of the room for a while. For matches longer than 5 minutes, use a host that keeps one server running, such as Render.

## Room codes

- **Create Room** gives you a 4-character code, shown on the 🔗 button at the top.
- Friends enter that code and press **Join**, or you press 🔗 to send them a direct link.
- Each room has its own match and score. A room closes when its last player leaves.
- When playing over Wi-Fi, do not share the link from a `localhost` page: it will not open on your friends' phones. The code always works.

## Rules

- The first 4 people in a room are players: P1, P3 = Red and P2, P4 = Blue. Everyone else is a spectator and joins the game automatically when a slot opens up.
- Up to 20 rooms can run at once (`MAX_ROOMS` in `server.js`). Small servers may handle fewer, so check yours before raising it.
- To change the winning score, speed and so on, edit the constants at the top of `game.js`.
