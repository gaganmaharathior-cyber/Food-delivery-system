# FOOD-DELEX

Food delivery + dine-in ordering. Three logins (customer, chef, delivery partner), a Node.js backend, live updates.

## Run it on your computer
Needs Node 18 or newer (no `npm install` required, there are no dependencies).

    node server.js
    # open http://localhost:3000

Open it in three tabs or on three devices on your network: customer, chef (password `chef123`), delivery (`ride123`).

Test the API: with the server running, in another terminal run `node test.js`.

## Settings (environment variables)
| Name | What it does | Default |
|---|---|---|
| `PORT` | Port to listen on | 3000 |
| `CHEF_PASS` | Chef password | chef123 |
| `RIDER_PASS` | Delivery partner password | ride123 |
| `SECRET` | Signs login tokens. Set a long random value in production | created once and saved in `secret.key` |
| `ALLOWED_ORIGIN` | Website allowed to call the API (only needed if the site is hosted elsewhere, e.g. `https://food-delex.com`) | `*` |
| `DATA_DIR` | Folder where `data.json` (the orders) is saved | this folder |

## Deploy on Render (free tier available)
1. Put this whole folder in a GitHub repo.
2. Render.com > New > Web Service > connect the repo.
3. Build command: leave empty. Start command: `node server.js`.
4. Add environment variables: `CHEF_PASS`, `RIDER_PASS`, `SECRET`.
5. Open the URL Render gives you: the site and the API are both there.
6. Custom domain: Render > Settings > Custom Domains > add `food-delex.com`, then add the DNS records Render shows.

Important: on free hosting the disk can be wiped on restart or redeploy, so `data.json` may reset.
For permanent storage use a persistent disk, or swap `data.json` for a database (PostgreSQL / Supabase).

## API
| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | /api/menu | anyone | Restaurants and dishes |
| POST | /api/login | anyone | `{role,name,password,rest}` returns a token |
| GET | /api/orders | logged in | Orders this user may see |
| POST | /api/orders | customer | Place an order `{rest,mode,table,addr,items:[{i,q}]}` |
| POST | /api/orders/:id/cook, ready, serve | chef | Kitchen steps |
| POST | /api/orders/:id/take, pick, drop | delivery | Delivery steps |
| POST | /api/orders/:id/rate | customer | `{stars:1-5}` after the meal |
| GET | /api/stream?token= | logged in | Live updates (Server-Sent Events) |
