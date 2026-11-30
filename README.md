# Campaign Studio

**Free, open-source cold-email outreach that runs on your own Windows computer.** Think Instantly or Lemlist, but with no subscription and no cloud: your leads, emails and passwords never leave your PC.

Paste in a list of businesses from anywhere: a spreadsheet, a lead service or an AI chat. Campaign Studio visits each business's own website to find and check a real email address.

[![Watch the 40-second video](marketing/promo-video.jpg)](../../releases/latest)

**[Download the installer and watch the video on the Releases page](../../releases/latest)**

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

### Finding leads with AI: be realistic

**AI lists aren't perfect.** AI tools are good at naming real businesses and their websites, but they sometimes list places that have closed, mix up websites, or **make up email addresses that look real**. Sending to made-up addresses means bounces, and bounces hurt your sender reputation and can get your email account blocked.

What Campaign Studio does about it:
- It opens each business's own website and looks for their email there. Emails it finds there are marked **Safest** or **Good** and ticked for you.
- Emails that only came from the AI are kept but marked **Not confirmed** and left unticked.
- Emails at domains with no mail server are thrown out.

How to get good results:
- **Use an AI that searches the web.** Gemini does by default. In ChatGPT, turn on Search. Without it, the AI answers from memory and gets more wrong.
- **Ask for websites, not just emails.** A real website is how Campaign Studio finds a real email. The app gives you a ready-made request to copy that asks for exactly this.
- **Ask for 25 to 50 at a time**, and be specific about the area ("dentists in Round Rock, Texas", not "dentists in Texas"). For more, ask for "50 more, different from the ones above".
- **Look before a big send.** Open a few websites from your results and make sure they're real businesses you'd want to email.
- **Expect gaps.** Many small businesses only have a contact form, so there's no email to find.

**For the best results, use your own verified list of leads.** A list that's been through a proper email-verification service means far fewer bounces. Treat AI lists as a way to top up your list, not your only source.

I've tried to make the tool as safe as possible:
- Every email address is checked before you can use it.
- Risky addresses are left unticked.
- Bounces and blocks are detected automatically.
- Campaigns pause by themselves when something looks wrong.

But no tool can promise zero bounces. A true "does this exact inbox exist?" check needs a paid verification service, because most home internet connections block the network port that check uses.

---

## What it does

![Dashboard](marketing/1-dashboard.png)

- **Campaigns:**
  - A first email plus follow-ups, sent slowly during your chosen hours.
  - Works from one or more Gmail accounts, or Zoho, Yahoo, iCloud or business email.
- **Find leads (with any AI chat):**
  - Fill in what kind of business and where, and copy the ready-made request into Gemini, ChatGPT or any AI chat.
  - Paste the answer back. Tables, numbered lists and spreadsheet rows all work.
  - Campaign Studio visits each business's website to find and check a real email address, then you add the good ones to a lead list.
- **Email checks:** every address is checked before you can use it.
  - Thrown out: domains with no mail server, typos (`gmial.com`), throwaway inboxes and template placeholders.
  - Each email is marked **Safest**, **Good**, **Risky** or **Not confirmed**. Only Safest and Good are ticked for you.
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
1. Download `CampaignStudio-Setup-<version>.exe` from the **[Releases page](../../releases/latest)** of this repository.
2. Windows may show **"Windows protected your PC"**. That happens with every new app that isn't code-signed. Click **More info → Run anyway**.
3. Click **Install**. It installs just for you (no admin password needed) and opens the app.
4. Follow the 4 steps on the Home screen: connect your email, add leads (import your own list, or use **Find leads**), write your emails, launch.

To uninstall: Windows Settings → Apps → Campaign Studio → Uninstall. It asks whether to keep your data.

### Option 2: run it from the source code
1. Install [Python](https://www.python.org/downloads/) for Windows. It was tested with Python 3.14.
2. Download this repository (green **Code** button → **Download ZIP**) and unzip it.
3. Double-click `Start Campaign Studio.bat`.

The app needs no extra packages. It runs on Python's standard library only.

The `guide\` folder has an illustrated PDF guide.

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
| `app\` | The app: a small local web server in Python (`server.py`, `engine.py` sends, `paste.py` reads pasted lists, `finder.py` finds emails on websites, `verify.py` checks them) and the interface in `app\web\`. |
| `guide\` | The PDF guide (made from the HTML file next to it). |
| `marketing\` | Screenshots and the video cover, made from demo data, not real people. |
| `installer\` | Builds the Windows installer (`build.py`) and the installer program itself (`setup_app.py`). |
| `Start Campaign Studio.bat` | Runs the app straight from the source code. |
| `Build Installer.bat` | Makes `release\CampaignStudio-Setup-<version>.exe`. |

## Licence

[MIT](LICENSE). Free to use, change and share. It comes with no warranty. See the responsible-use notes above.
