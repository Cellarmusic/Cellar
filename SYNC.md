# Cellar account sync

Sign in once on your PC and once on your phone. Then these stay the same on both:

- Settings (accent, UI style, visualizer, and so on). Volume stays separate on each device.
- Playlists
- Liked songs
- Recently played
- The list of songs on each device. Open **Settings → General → Cloud account → Manage** to see which songs your other devices have and this one doesn't.

Music files never get uploaded. Each device plays its own files.

## How it works

- The backend is the Supabase project `yazcsikqfkyxdyukbfut`, with one table, `public.user_sync`. Row-level security lets each user read and write only their own rows.
- Songs are matched across devices by **artist + title**, ignoring capital letters, accents and punctuation, because file paths differ between a PC and a phone.
- If a playlist or like points to a song this device doesn't have, the entry is kept aside, not deleted. It shows up again when that song is added to this device.
- Each section (settings, playlists, likes, history) syncs as a whole, and the newest change wins. When a device signs in for the first time, its playlists and likes are combined with the account's, not overwritten.
- Changes sync about 2 seconds after you make them, instantly through realtime to other open devices, and also when the app gets focus and every 60 seconds.

## Files

| Path | What |
| --- | --- |
| `sync/cellar-sync.js` | Sync logic and the account dialog (shared by both apps) |
| `sync/sync-config.js` | Supabase URL and publishable key |
| `sync/supabase.js` | supabase-js 2.86.0 (UMD build) |
| `desktop/` | Electron app source, with the three sync files copied in |
| `mobile/www/` | Capacitor web assets, with the three sync files copied in |

After changing anything in `sync/`, copy the files into both apps:

```sh
for d in desktop mobile/www; do cp sync/*.js "$d/"; done
```

## Building

- **PC:** `cd desktop && npm install && npm run dist`
- **Android:** copy `mobile/www/*` into your Capacitor project's `www/` folder, run `npx cap sync android`, then build in Android Studio. This repo has no source for the native `CellarStorage` plugin (it came only from the APK), so keep your existing Android project.

## Supabase settings to check

- **Authentication → Sign In / Providers → Email → "Confirm email".** If it's on, new users must click the link in an email before they can sign in. The link opens a web page that may not load (the default Site URL is `localhost`), but the account still gets confirmed. Turn it off for the simplest experience, or set **Authentication → URL Configuration → Site URL** to a page you own.
- There is no "forgot password" option in the app yet.
