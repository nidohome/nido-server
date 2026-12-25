# Nido Server

The heart of Nido. It runs at home, for example on a NAS, a mini PC or a Mac, and takes care of devices, rooms, scenes, routines, photos, files and media. No cloud, no account with us.

You set it up in the browser, in the admin area. The apps live in their own repos and talk to the server through its API.

![Admin area](docs/images/admin.jpg)

## Install

```
curl -fsSL https://nidohome.org/install.sh | sh
```

**This command works once the first version is released** (see [Releasing](#releasing)). Run it again later to update Nido.

| Device | How Nido runs there |
| --- | --- |
| Linux, NAS | With Docker. If Docker is missing, the script offers to install it; on a Synology NAS it points you to "Container Manager". Lives in `~/nido`, as root in `/opt/nido`, on Synology in `/volume1/docker/nido`. |
| Mac | Directly, without Docker and without admin rights. Node.js is included. Starts when you log in. Lives in `~/Library/Application Support/Nido`. |

Options go after `sh -s --`, for example `… | sh -s -- --port=8090 --storage=/mnt/disk`. `--help` lists all of them, `--remove` removes Nido and keeps your data.

## Run from source

These repos have to sit next to each other:

```
nidohome/
├── nido-server/
├── nido-plugins/
├── nido-themes/
└── nido-app-desktop/     dashboard and web apps, run "npm ci" and "npm run web" once
```

**With Docker:**

```
cd deploy
docker compose -f docker-compose.yml -f build.yml up -d --build
```

**Without Docker** (needs [Node.js 24](https://nodejs.org)):

```
npm ci --ignore-scripts
npm run build
NIDO_WEB=../nido-app-desktop/web npm start
```

On Windows you can also double-click `deploy/Start Nido Server.cmd`.

Then open `http://localhost:8080`, or `http://nido.local:8080` from your home network. No smart devices yet? The "Simulator" plugin gives you made-up ones to try.

## Structure

| Folder | What it is |
| --- | --- |
| `server` | The server (Node.js, no build step) |
| `admin` | The admin area in the browser |
| `packages/shared` | API types, connection to the server |
| `packages/ui` | Shared interface components (admin area and web apps) |
| `deploy` | Install script, Docker Compose, optional Jellyfin and Samba |
| `scripts` | Build the Mac package, find missing translations |

In `server/src`:

| Folder | What it is |
| --- | --- |
| `api` | Interface for the apps: HTTP and live connection |
| `home` | Devices, rooms, scenes, routines, plugins |
| `storage` | Files, photos and media on your storage, plus the encrypted vault of Nido Passwords |
| `network` | Home network, Nido Connect, linking |
| `core` | Sign-in, database, settings, backups |

The interfaces of Photos, Files, Media and Passwords are not in here but in the app repos. The server only manages their data. It cannot open the Nido Passwords vault: encryption happens on your devices and the key never reaches the server.

`packages/` is maintained here. [nido-app-desktop](https://github.com/nidohome/nido-app-desktop) has a copy and updates it with `npm run sync:shared`.

## Settings

| Variable | Meaning |
| --- | --- |
| `NIDO_PORT`, `NIDO_HTTPS_PORT` | Ports, 8080 and 8443 by default |
| `NIDO_DATA` | Folder for the database and settings |
| `NIDO_PLUGINS` | Folder with the bundled plugins |
| `NIDO_THEMES` | Folder with the bundled themes |
| `NIDO_WEB` | Folder with the built web apps from nido-app-desktop. Without it the server only serves the admin area |

## Develop

```
npm run dev                     server, restarts on changes
npm run dev -w @nido/admin      admin area with live preview
npm test                        tests
npm run typecheck               check types
```

## Photo backup

Optional, set up in the admin area under *Backups*. Nido copies photos and files to a second disk or to another mounted NAS. You choose the target, scope, schedule, retention and verification. If you already back up another way, leave it off.

- The target holds normal folders and files, plus instructions for restoring them.
- It can be encrypted, with its own password and recovery code. Names, albums and accounts are then unreadable too. The number, approximate size and time of the files stay visible. You can turn encryption on or off or change the password at any time, and Nido converts existing files on the next run.
- Each file is encrypted on its own with AES-256-GCM, and scrypt protects the password. The format is described in `server/src/storage/vault.ts`. `Nido-Backup öffnen.html` on the disk opens everything in a browser, without Nido and without internet.
- The server keeps the key in `backup-key.json` in the data folder. It is not part of any database backup. A freshly installed server asks for the password.
- If the disk is not there, Nido writes nothing and tries again every hour.
- If more than half of the originals suddenly disappear, the backup removes nothing until someone decides.

## Nido AI

In the admin area under *Nido AI*. A language model that runs entirely at home: it controls devices and suggests routines when you say it in your own words ("Make the living room cozy"). The dashboard has "Ask Nido" below the greeting.

- It uses llama.cpp and Qwen3 models in three sizes (1.8 GB, 2.5 GB and 5 GB). Nido only downloads them when an admin explicitly asks for it, verifies the checksums and stores them in the data folder under `ai/`. After that the AI needs no internet.
- Any Nido device in your home can do the computing. Nido shows all paired devices with their memory and suggests the strongest one; a Mac mini with Apple silicon is the fastest. The device with your rooms then asks that one. You pair them with a code, just like storage.
- The permissions of the person asking apply. Nido AI never opens doors, but it can lock them. Nido enforces this in its own code, not in the model. Routines are only a suggestion until you save them.
- Set `NIDO_AI_URL` to use a llama.cpp server that is already running.

## Languages

Nido is available in English and German. You set the language in the settings: for the whole home in the admin area, for a single device in the admin area or on the dashboard. If nothing is set, each device uses the language of its browser or system. Error messages come back in the language of the device, push notifications in the language the phone had when you turned them on.

Texts in the code are written in German, and the German text is also the key: `t('Gerät entfernen')`, with placeholders `t('{0} Geräte', n)`. Translations are a simple "German → translated" list. If an entry is missing, the German text stays.

- `lang/en.json`: server and admin area
- `packages/ui/lang/en.json`: shared components such as sign-in and notifications
- `nido-app-desktop/apps/<App>/lang/en.json`: dashboard, Photos, Files, Media, Control
- `nido-plugins/<plugin>/lang/en.json`: one per plugin, including its error messages
- Themes bring their name and description in the manifest under `i18n`

`node scripts/i18n.mjs lang/en.json admin/src` finds missing translations. Another language needs an entry in `packages/shared/src/i18n.ts` and an `xx.json` next to each `en.json`.

## VPN for when you are out

In the admin area under *On the go*, section WireGuard. The server itself is the VPN server, no outside service is involved. For each phone you choose what goes through the tunnel:

- **Everything through home**: the whole phone uses your home connection, including IPv6. It asks your own router for names. On someone else's Wi-Fi nobody sees what you open.
- **Whole home network**: Nido, router, printer and NAS are reachable, everything else goes directly to the internet.
- **Only Nido**: just the Nido Server.

For the first two the server forwards traffic (Linux, `iptables`, `ip_forward` has to be on, which Docker usually does already). Each phone only gets as far as you set it up, even if someone changes the tunnel on the phone. You need a UDP port forward in your router and a dynamic DNS address. On the iPhone, "On-Demand Activation" in the WireGuard app turns the tunnel on everywhere except on your own Wi-Fi; on Android it is "Always-on VPN". After the QR code, the admin area shows this step by step.

## Releasing

1. While nido-plugins, nido-themes and nido-app-desktop are private, add a GitHub token with read access to them as the secret `NIDO_REPOS_TOKEN`.
2. Set `VERSION` in `server/src/core/config.ts` and push a matching tag, for example `v0.1.0`. GitHub tests, builds and starts the image once as a trial. After that the image `nido-server` and the Mac package `nido-mac` are on ghcr.io.
3. The first time, make both packages public on GitHub. They contain the server's source code, readable for everyone, even if the repo stays private.
4. Copy `deploy/install.sh` to the nido-website repo so it is available at `nidohome.org/install.sh`.

## Updates and notifications

In the admin area under *Settings*. Nido asks GitHub for a new version twice a day (you can turn this off) and installs it at the press of a button or at night. In Docker the update helper from `deploy/docker-compose.yml` does this, on the Mac `install.sh`, from source `git` and `npm`. Nido creates a backup before every update.

Push notifications use Web Push, directly from the server to the browser's push service, encrypted and with nobody in between. This needs a secure connection: `localhost`, Tailscale or another valid certificate. On the iPhone it works with Nido as a web app on the Home Screen.

## Themes

In the admin area under *Appearance*. A theme is CSS with images and fonts and may freely change the look of all interfaces. JavaScript and files from the internet are not allowed. The bundled themes come from [nido-themes](https://github.com/nidohome/nido-themes), which also explains how to build your own. Yours are stored in the data folder under `themes/`.

## Disks and RAID

The admin area shows all Nido devices in your home under *Storage*, each with its bays, disks and storage pools.

- Nido recognizes Linux RAID (Synology, QNAP, UGREEN, Asustor, TerraMaster and most home servers), Synology SHR, ZFS and Btrfs across several disks. Also single disks, USB disks and network shares.
- Everything comes from `/sys` and `/proc`, which the Docker container can see without special rights. ZFS also needs the `zpool` program.
- The number of bays comes from the model. If Nido does not know the model, it counts the disks and you enter the right number yourself.
- Each folder shows which pool it is on, how much space is left and how many disks may fail.
- If a disk goes missing, a pool fails or a disk gets hotter than 60 °C, Nido tells you once. While a pool is rebuilding, photo search and photo backup wait until it is done.
- The server finds other Nido devices on the home network (mDNS, id in the TXT record). It only looks at their disks after you pair them with a code from the other device. Paired devices see disks and RAID only, no files. The linked Nido storage needs no code.
- The switch *Show sample devices* adds a Synology with SHR, a UGREEN in the middle of a rebuild and a home server with ZFS. They run through the same code as a real device (`server/src/storage/hardware-demo.ts`).

## Security

- There are no default passwords. Without a PIN, Nido does not open any door.
- Every device has its own access and can be blocked in the admin area.
- On the home network Nido runs over HTTP, and encrypted over `https://nido.local:8443` with its own certificate.
- Never forward ports 8080 and 8443 in your router. For access from outside, the admin area offers Nido Connect (port 8444, only for Nido apps with their own key), Tailscale (no port forward) and WireGuard for experienced users. You can also make photo links public there, in which case only the guest page is reachable.

## Status

The automated tests pass. The install script was tested on a Mac with a simulated download server, and its Docker path only with a simulated Docker. Docker, Tailscale, Nido Connect and real devices are not tested yet. Disks and RAID were only tested with recreated system files, not on a real NAS.

## Contributing

Bug reports, plugins, themes, code and test reports are welcome. The [contributing guide](https://github.com/nidohome/.github/blob/main/CONTRIBUTING.md) shows how to start, and you can reach us on [Discord](https://discord.gg/mFAbaxENmp).

## License

[AGPL-3.0](LICENSE), © 2026 Mio and Sandro. Anyone may use, change and share Nido. If you share a modified version or run it for others, you have to publish your code too. Third-party components keep their own licenses. The name and logo are not included.
