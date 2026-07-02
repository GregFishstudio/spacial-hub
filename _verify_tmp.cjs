const { chromium } = require('playwright');
const shotDir = 'C:\\Users\\info\\AppData\\Local\\Temp\\claude\\c--Users-info-Documents-00-Fish-studio-006-Applications-spacial-hub\\c1086419-f428-4fbf-8a54-647a51a21a41\\scratchpad';
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const logs = [];
  page.on('console', (msg) => logs.push(`[${msg.type()}] ${msg.text()}`));
  page.on('pageerror', (err) => logs.push('pageerror: ' + err.message));
  await page.goto('http://localhost:5176/');
  await page.waitForSelector('text=SPATIAL HUB');
  await page.click('button:has-text("Charger une démo")');
  await page.waitForSelector('text=Dossiers');
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${shotDir}/w1_long_wait.png` });
  console.log('LOGS:\n' + logs.join('\n'));
  await browser.close();
})();
