# Solar Monitor

A local-first monitor for a Solis grid-tied string inverter. It reads the
inverter through its Wi-Fi datalogger stick over **Modbus TCP on your LAN**,
keeps its own history, and serves a phone-friendly dashboard. The Solis reader works without a vendor cloud. An optional second source
reads a Hoymiles station via S-Miles Cloud.

**Read-only.** The Modbus client (`src/modbus.ts`) implements only function
code 04 (Read Input Registers). Nothing in this app can change an inverter
setting, and the HTTP API refuses anything but GET.

## Production on the mini PC

Since 2026-11-27 the **mini PC** runs the live Solar Monitor. Its Linux VM
hosts the dashboard, SQLite history and Android gateway. This WSL checkout
is for development. Its database can be months behind production.
**Do not run `npm start`, `npm run dev` or `npm run diagnose` here while
the production reader is active.** The Solis stick only handles one reader
reliably.

The private homelab README lists the SSH destination and deployment procedure.
Keep LAN addresses and credentials out of this public repository. On the VM,
check `systemctl is-active solar-monitor solar-mobile` and
`curl -fsS http://127.0.0.1:3100/api/live`. The mobile app loads the dashboard
from this server. Deploying the web UI needs no APK rebuild.

The homelab deploy script ships committed HEAD and preserves `data/` and
`.env*.local`. Configure Hoymiles as the service user in the production
working directory. A successful setup on a development machine alone does
not activate the source in production.

## Setup for a new installation

Requires Node.js 22.16 or newer (it runs TypeScript directly and uses the
built-in `node:sqlite`).

```bash
cp .env.example .env.local     # then set STICK_HOST to the stick's LAN IP
npm install                    # dev tooling only (type-checking)
npm start                      # dashboard on http://<this-machine>:3100
```

Give the stick a DHCP reservation in your router so its address doesn't change.

**Where to run it.** Any always-on Linux machine on the same LAN as the stick
works: a small home server, a VM or a container. A Windows PC under WSL also works
but stops when the PC sleeps or shuts down. The Windows-only pieces
(`deploy/windows-*.ps1`, desktop toast alerts) apply only to WSL hosts. Run one
reader at a time: the stick handles a second Modbus client badly, so a development
copy on another machine must not poll the same stick while production does.

| Variable | Default | Meaning |
|---|---|---|
| `STICK_HOST` | — | Datalogger IP (required) |
| `STICK_PORT` | `502` | Modbus TCP port |
| `STICK_UNIT` | `1` | Inverter Modbus address (see the inverter's screen) |
| `POLL_SECONDS` | `300` | Seconds between reads (minimum 5; ±10% jitter above 60) |
| `MODBUS_REPLY_TIMEOUT_SECONDS` | `10` | Reply deadline, 10–300 s; `120` enables the longer-wait experiment and disables immediate retries |
| `MODBUS_TRACE_PATH` | unset | Optional rotating JSONL diagnostic log; keep it under `data/` |
| `ALERT_MINUTES` | `15` | Desktop alert after this long without readings in daylight (`0` = off; Windows toast under WSL) |
| `PLANT_NAME` | `My solar plant` | Title on the dashboard |
| `PLANT_KWP` | — | Panel capacity in kWp; enables % of capacity and kWh/kWp |
| `HTTP_HOST` / `HTTP_PORT` | `0.0.0.0` / `3100` | Dashboard listener |
| `DB_PATH` | `data/solar.db` | History database |

`npm run check` type-checks the project.

## Optional Hoymiles station (experimental)

On the machine running the monitor, use Node.js 24.7+ and run
`npm run hoymiles` from the project directory. Enter the S-Miles Enduser
login and password in the terminal. The command authenticates against
`https://neapi.hoymiles.com` and checks station telemetry. If several stations
are available, select one with `npm run hoymiles -- ID`. The command lists
up to 100 station IDs. Check the reported W and kWh against S-Miles.

After a successful read, the command stores the login, **plaintext password**
and station ID in `.env.hoymiles.local` (owner-only permissions, ignored by Git).
Keep this file private and out of shared backups. On the mini PC, run
`sudo systemctl restart solar-monitor`. Verify that `/api/live` contains a
non-null `hoymiles` reading after the first cloud query. To disable polling, move the file out of the
project to a private location and restart. The web and Android dashboards
both use the same server. No phone update is required.

The client uses the unofficial [S-Miles web protocol](https://github.com/Philra94/homeassistant-hoymiles-cloud).
Compatibility depends on the account and regional API. The dashboard adds the
**whole selected station** to Solis. Select only a station with no overlapping
generation. Query time is local and readings may lag. A missing measurement
leaves the sum blank. The Energy chart stacks
both inverters. The Power chart shows their sum; its legend switches to either
inverter alone. The sum follows the Solis readings and interpolates Hoymiles
between samples, so it has a gap whenever Solis has none. Capacity calculations
remain Solis-only.
Cloud samples are stored separately in SQLite in `hoymiles_readings` every five
minutes, with increasing delays on failure. No historical backfill is performed.

### Checking Bluetooth range from Windows

Run this in WSL on a PC with a Bluetooth adapter while the inverter is powered.
The test requests BLE scan responses for two minutes, without connecting or
changing any pairing. It prints counts and signal strength only.

```bash
powershell.exe -NoProfile -NonInteractive -Command '& ([scriptblock]::Create([Console]::In.ReadToEnd())) -Seconds 120' < scripts/check-hoymiles-ble.ps1
```

From Windows PowerShell 5.1 you can also run
`./scripts/check-hoymiles-ble.ps1 -Seconds 120`. Optionally pass `-Serial`
with the device serial to check for a matching name suffix. The counts refer
to advertisements, including repeats. Name prefixes are heuristics. A match
alone cannot confirm support for local telemetry. A zero count can also mean
the device is out of range or uses a different name. This diagnostic is
independent of S-Miles Cloud polling.

## Capture the next Modbus failure

Install `tcpdump` once, then run this from the project directory in a terminal
on the machine that runs the monitor:

```bash
sudo apt-get install tcpdump
npm run diagnose
```

Stop any existing solar monitor first. `npm run diagnose` asks sudo to start a
passive capture, waits for tcpdump to report that it is listening, then starts
one monitor with a **120-second reply deadline** and diagnostic logging enabled.
The monitor runs as your normal user. If capture cannot start, it does not start
polling. `npm run capture` starts only the capture if you need separate terminals.

Start this before restarting the stick. The app marks a still-unanswered request
at 10 seconds, continues waiting on that same socket until 120 seconds, and does
not resend or reconnect during that wait. A late valid reply completes normally.
At 120 seconds it logs the timeout and closes the connection; the next attempt
waits for the next scheduled poll. TCP keepalive remains enabled as before.
This changes timeout handling for an experiment; it is not a proven fix.

Evidence stays local and gitignored:

- `data/diagnostics/modbus.jsonl` plus `.1`–`.3`: four rotating files, about
  4 MB each. Each event includes UTC time, monotonic elapsed time, process/run ID,
  connection ID, endpoint details, transaction ID where applicable, request and
  received bytes, deadline markers, and local/peer socket events. Startup records
  the effective settings. A write callback is explicitly **not** a TCP ACK.
- `data/captures/<UTC-start>/modbus.pcap*`: eight rotating files, about 8 MB
  each, containing only TCP traffic on the configured Modbus port. A port filter
  keeps working across DHCP changes. It can include other traffic on that port
  visible from this machine, but not other clients' traffic on a switched LAN.
  Stick-to-cloud traffic and HTTP credentials are not included.

After a failure, leave capture running through the 120-second deadline, cleanup,
and preferably the next scheduled connection attempt. Then press Ctrl+C in the
diagnostic terminal to flush the capture and stop the monitor. Preserve the whole
capture directory and all four JSONL files before the next run. Rolling files
eventually overwrite old evidence; they do not automatically freeze on failure.
Check tcpdump's final dropped-packet count when interpreting a capture.

To review packets with absolute TCP sequence numbers and UTC timestamps:

```bash
TZ=UTC tcpdump -nn -tttt -S -r data/captures/<UTC-start>/<pcap-file>
```

Correlate the connection's local port and request bytes in the JSONL trace with
the pcap. `reply-slow` followed by a valid reply shows recovery during the longer
wait. A peer FIN/RST before `local-end` differs from a client-initiated cleanup.
ACKs prove delivery to the TCP stack, not successful Modbus processing. A capture
cannot by itself prove an internal firmware deadlock or an RS485 collision.

For normal operation, exit the diagnostic run and use `npm start`; the deadline
defaults to 10 seconds unless overridden in `.env.local`. Keep the poll interval
unchanged between comparative runs. `npm test` exercises late replies, timeout
cleanup, peer closure, connection cancellation, malformed replies, log rotation,
and retry suppression without contacting the stick.

## How it works

```
Phone/browser ──HTTP──► server (src/) ──Modbus TCP :502, FC04 only──► datalogger stick ──► inverter
                           │
                           └── data/solar.db (every reading + day/month/year totals)
```

- **Polling:** one persistent connection, reused for every read and reopened
  only when it breaks. With a new connection per read, the S5-WIFI-ST's port
  502 stopped accepting connections after minutes to hours and stayed closed
  until the stick was restarted. The suspected cause is that it serves very
  few clients and doesn't reliably free a slot when a connection closes. A failed read is retried
  once, 20 s later. Ctrl+C closes the connection properly before exiting.
- **Failures:** the dashboard and alerts tell apart *busy* (clears by itself),
  *Modbus stopped* (refused for 10 min while the stick is on the network:
  unplug the stick for 10 s) and *unreachable* (night, or a new DHCP address,
  which the app finds by scanning for the stick's login page). Every attempt is
  logged; `node scripts/attempts.ts [date] [--all]` prints the timeline.
- **Night:** a grid-tied inverter powers the stick from the panels, so it is
  off after sunset. The dashboard shows "Asleep" and the last values. This is
  normal, not an error.
- **History:** every reading is stored. Day, month and year totals come from the
  inverter's own counters (today/yesterday, this/last month, this/last year), so
  they stay right even if polls are missed. Readings from before the app started
  exist only in the vendor cloud.
- **Registers:** the 0-based input-register block 2999–3044 of a Solis string
  inverter (`src/inverter.ts`). The grid voltage address was matched against
  live values, not taken from the published map.

## Datalogger notes

- Tested with an S5-WIFI-ST stick: web page with HTTP Basic auth, Modbus TCP on
  502, nothing on 8899.
- Frequent local polling has been reported to knock SolisCloud offline on some
  S5 firmware. Keep `POLL_SECONDS` gentle unless the stick's internet access is
  blocked.
- The stick's Modbus service sometimes stops answering for hours while its web
  page still works. Unplugging the stick for 10 seconds restarts it without
  touching its settings.
- Modbus TCP has no authentication: anything on the LAN can talk to port 502.

## Scripts

- `node scripts/discover.ts <a.b.c>`: find hosts with stick-like ports open.
- `node scripts/lan-snapshot.ts <a.b.c> baseline|compare`: spot new devices
  (Windows/WSL only; it uses `powershell.exe`).
- `node scripts/probe-modbus.ts <ip> [start] [count] [unit]`: one raw FC04 read.
- `node scripts/import-report.ts <Plant Report.xls> ...`: import SolisCloud
  "Plant Report" exports. A yearly report fills months; a monthly report fills
  days. Only the period and energy columns are read.
- `node scripts/backfill.ts 2026-01=812 ...`: enter past months or days the
  inverter no longer reports over Modbus (copy them from its screen's energy
  records). `--list` shows what's stored and how much of the year counter is
  still unsplit.

## Android app and remote access

The Android app displays the dashboard in a WebView, with native QR scanning,
device certificates and automatic home/remote connection selection. It follows
the phone's light/dark theme and supports en-US and pt-BR. The footer shows the
installed app version/build (or dashboard version in a browser), a language
selector, and the polling interval in minutes. After linking once at home, no VPN app is needed
on the phone: the independent mobile gateway uses the existing home-to-VPS
WireGuard tunnel and authenticates each phone over HTTPS.

See [Android setup, build and deployment](docs/android-mobile.md). The LAN
dashboard includes an APK download link in its footer. The gateway runs
separately from the monitor and does not poll the inverter.

### Remote access over an existing WireGuard tunnel

If the monitor's machine and your phone already have WireGuard profiles on the
same VPS, the dashboard can use that private network directly. No additional
public dashboard port or web proxy is needed.

1. Keep WireGuard active on the machine running the monitor. Its HTTP listener
   must include the WireGuard address (`HTTP_HOST=0.0.0.0` does this).
2. Activate the phone's WireGuard profile. Its peer `AllowedIPs` must include
   the home machine's tunnel address, and the VPS must permit forwarding between
   the phone and home peers. Reuse existing working settings.
3. On the phone, open `http://<home-wireguard-ip>:3100`. Turn Wi-Fi off to check
   that access works through mobile data. The normal LAN URL remains available.

The current dashboard has no application login. Access over this route relies
on the WireGuard peer keys and firewall rules. Keep port 3100 private; do not
forward it from the VPS's public interface. The machine running the monitor and
the home tunnel must stay running for remote access (on a Windows/WSL host, that
means the PC and WSL too). Treat phone profile files and QR codes as
credentials; keep them out of this repository and chat logs.

## Privacy

Real IPs, serials and credentials live only in `.env.local`, `.env.mobile.local` and `data/`, all
gitignored. Keep it that way in code, docs and commit messages.

### Input history and daily backup

Tap a solar string to view its recorded DC power curve and browse previous days.
With S-Miles configured, tap **Hoymiles** in the same table for the whole station’s
AC output history. Samples use the local query time and can lag production.
Power is calculated from the stored voltage × current; old inverter energy
totals cannot reconstruct missing per-string readings. Opening a graph only
queries the local database.

`npm run backup` creates and checks a compressed SQLite snapshot, including WAL
data. `bash scripts/install-backup-service.sh` enables the daily user timer.
Cloudflare R2 upload is optional and disabled until configured in the ignored
`.env.backup.local`. See [backup and restoration instructions](docs/operations/backups.md).
