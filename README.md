# Campaign Studio

**Free, open-source cold-email outreach that runs on your own Windows computer.** Think Instantly or Lemlist, but with no subscription and no cloud: your leads, emails and passwords never leave your PC.

It comes with a **Google Maps browser extension** (Chrome and Edge) that collects local businesses, finds their email addresses and tells you which ones are hot leads for what you sell.

![Dashboard](marketing/1-dashboard.png)

---

## ⚠️ Please read first

### Use it responsibly

This tool sends real emails from your real email account. Please be a good sender:

- **Only email people who might genuinely want what you offer.** Relevant, personal, short emails, not blasts.
- **Respect opt-outs straight away.** Campaign Studio handles "unsubscribe" and "remove me" replies for you. Never re-add those people.
- **Follow the law where you and your leads are.** For example the US CAN-SPAM Act, the EU/UK GDPR and PECR, Canada's CASL and Australia's Spam Act 2003. They cover things like identifying yourself, including a postal address, and having a reason to contact someone.
- **Keep volumes low.** The built-in warm-up and daily limits are there to protect your email account and your reputation. Don't work around them.
- **Don't use it for spam, scams or harassment.** If that's the plan, this isn't the tool for you.

You are responsible for how you use it.

### About the Google Maps extension: be realistic

I want to be upfront: **the extension has flaws.**

- **It won't find you a crazy number of leads.** Google Maps only shows a limited number of results per search (about 9 if you're not signed in to Google, about 120 at most if you are), and many small businesses don't put an email address on their website at all.
- **Google changes Maps often**, so parts of the extension can break until they're fixed.
- **Collecting from Google Maps may go against Google's terms of service.** Use it lightly and at your own risk.

**For the best results, pair it with your own verified list of leads.** A list that's been through a proper email-verification service means far fewer bounces. Bounces hurt your sender reputation and can get your email account blocked. Use the extension to top up your list, not as your only source.

I've tried to make the tool as safe as possible:
- Every email address is checked before you can use it.
- Risky addresses are left unticked.
- Bounces and blocks are detected automatically.
- Campaigns pause by themselves when something looks wrong.

But no tool can promise zero bounces. A true "does this exact inbox exist?" check needs a paid verification service, because most home internet connections block the network port that check uses.

---

## What it does

- **Campaigns:**
  - A first email plus follow-ups, sent slowly during your chosen hours.
  - Works from one or more Gmail accounts, or Zoho, Yahoo, iCloud or business email.
- **Find leads (Google Maps extension):**
  - Search Google Maps and press **Collect** in the side panel. Batch searches across many areas work too.
  - The businesses go to Campaign Studio by themselves, and it visits each website to find an email address.
- **Email checks:** every address is checked before you can use it.
  - Thrown out: domains with no mail server, typos (`gmial.com`), throwaway inboxes and template placeholders.
  - Closed businesses are skipped.
  - Each email is marked **Safest**, **Good** or **Risky**. Risky ones stay unticked.
- **Hot leads:** pick **What do you sell?** once:
  - websites
  - marketing and reviews
  - booking software
  - recruiting
  - supplies for established businesses
  - services for new businesses

  Every business is then marked **Hot**, **Warm** or **Cold** with the reason, for example "Website last updated 2016", "No online booking", "Hiring right now" or "Only 12 reviews". Hot leads go to the top. Review counts need the browser to be signed in to Google.
- **Personalisation:**
  - Variables such as `{{first_name}}` and `{{company}}`, plus any spreadsheet column.
  - Fallbacks for missing values.
  - `{Hi|Hello|Hey}` random variations.
- **A/B testing:** write 2–4 versions of any email. Leads are split evenly, and the Results tab shows the winner.
- **Email health check:** a live score while you write, covering length, spam words, links, capitals, personalisation and whether you ask a question.
- **Inbox:**
  - Replies appear in the app, including ones that land in Spam.
  - Sequences stop when someone replies.
  - The whole company stops getting emails when anyone there replies.
- **Safety:**
  - Warm-up (10 → 30 emails a day) and daily limits.
  - Unsubscribe handling and bounce detection.
  - Automatic pause when bounces get too high.
  - Gmail "message blocked" detection, so the account rests for a day.
  - No double-emailing across campaigns.
- **Insights:** reply rate, funnel, best times to send, which email gets replies, and account health.
- **Polish:** dark mode, Ctrl+K search, live activity feed.

## Install

### Option 1: the installer (easiest)
1. Download `CampaignStudio-Setup-<version>.exe` from the **Releases** page of this repository.
2. Windows may show **"Windows protected your PC"**. That happens with every new app that isn't code-signed. Click **More info → Run anyway**.
3. Click **Install**. It installs just for you (no admin password needed) and opens the app.
4. Follow the 4 steps on the Home screen: connect your email, import leads, write your emails, launch.

To uninstall: Windows Settings → Apps → Campaign Studio → Uninstall. It asks whether to keep your data.

### Option 2: run it from the source code
1. Install [Python](https://www.python.org/downloads/) for Windows. It was tested with Python 3.14.
2. Download this repository (green **Code** button → **Download ZIP**) and unzip it.
3. Double-click `Start Campaign Studio.bat`.

The app needs no extra packages. It runs on Python's standard library only.

### The Google Maps extension
1. In the app, open **Find leads → Extension setup** and follow the steps. It shows you the folder to load.
2. In Chrome or Edge, open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode**, click **Load unpacked** and pick that folder.
3. Copy the pairing code from the app into the extension's side panel.
4. **Sign in to Google in that browser.** Signed out, Maps shows only about 9 results per search and hides review counts.

The `guide\` folder has illustrated PDF guides for the app and the extension.

## Build the installer yourself
1. Change the version number in `app\version.py` if you like.
2. Double-click `Build Installer.bat`. It installs PyInstaller if needed. The setup file appears in `release\`.

## Where your data lives
- **Installed app:** `%LOCALAPPDATA%\Campaign Studio\Data`. Settings → "Your data" opens it.
- **Running from source:** the `data\` folder next to `app\`. It's in `.gitignore`, so it's never uploaded.
- **Passwords:** email App Passwords are encrypted with your Windows login.

## Project layout

| Folder / file | What it is |
|---|---|
| `app\` | The app: a small local web server in Python (`server.py`, `engine.py` sends, `finder.py` finds emails, `verify.py` checks them, `heat.py` scores hot leads) and the interface in `app\web\`. |
| `extension\` | The Google Maps extension (Chrome/Edge, Manifest V3). |
| `guide\` | PDF guides (made from the HTML files next to them). |
| `marketing\` | Screenshots made from demo data, not real people. |
| `installer\` | Builds the Windows installer (`build.py`) and the installer program itself (`setup_app.py`). |
| `Start Campaign Studio.bat` | Runs the app straight from the source code. |
| `Build Installer.bat` | Makes `release\CampaignStudio-Setup-<version>.exe`. |

## Licence

[MIT](LICENSE). Free to use, change and share. It comes with no warranty. See the responsible-use notes above.
