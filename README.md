# '3urfti (غرفتي)

A web app that helps Arab college students find compatible roommates, make friends, and build community.

**🌐 Live site: https://urfti-397766336196.europe-west1.run.app**

## How to run it on your computer

The site now has a **server** (a program that saves everyone's accounts), so double-clicking `index.html` is no longer enough.

1. Open PowerShell in this folder.
2. Type `npm start` and press Enter.
3. Open **http://localhost:8080** in your browser.
4. Click **Sign Up** to make an account, or **Log In → Demo (female) / Demo (male)** to jump straight in.

No installing needed: the server only uses tools built into Node.js. On your computer, data is saved in `.data/db.json` (delete that folder to start fresh).

## How to put it online (Google Cloud)

The live site runs on **Cloud Run** (runs our server at a public `https://` address) and saves data in **Firestore** (Google's database).

**One-time setup**

1. Make a project at https://console.cloud.google.com/projectcreate and copy its **Project ID**.
2. Turn on billing for it at https://console.cloud.google.com/billing. Google asks for a card, but a small school project stays inside the free tier. Setting a budget alert there is a good idea.

**Every time you want to update the live site**

```powershell
.\deploy.ps1 -ProjectId urfti-qfigp
```

It prints the site's address when it's done (our live project is `urfti-qfigp`; use your own Project ID if you set up a new one).

## What's inside

| File | What it controls |
|---|---|
| `index.html` | The front cover (landing page) and the Sign Up / Log In pop-ups |
| `dashboard.html` | The Discover page: filters, student cards, profile pop-up, chat helper |
| `js/i18n.js` | **Every word on the site** in English and Arabic |
| `js/data.js` | Universities, interests, and the 24 sample students |
| `js/store.js` | The website's link to the server: loads and saves accounts, requests and chats |
| `css/styles.css` | Extra styling (fonts, chips, animations) |
| `server/server.js` | The backend: sign up, log in, profiles, requests, chats, and the 🔒 same-gender rule |
| `server/db.js` | The database: Firestore on Google Cloud, a simple file on your computer |
| `deploy.ps1` | Puts the site online with Google Cloud |
| `ARCHITECTURE.md` | The full plan for the real app: server, database, AI chatbot |
