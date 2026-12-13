// Puppeteer comes in through @hyperframes/producer (motion videos). We never use
// its own Chrome download: motion renders use @sparticuz/chromium-min on Vercel
// or HYPERFRAMES_BROWSER_PATH locally, so skip the ~170 MB download on install.
module.exports = { skipDownload: true };
