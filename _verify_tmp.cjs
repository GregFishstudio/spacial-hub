const { chromium } = require('playwright');
const shotDir = 'C:\\Users\\info\\AppData\\Local\\Temp\\claude\\c--Users-info-Documents-00-Fish-studio-006-Applications-spacial-hub\\c1086419-f428-4fbf-8a54-647a51a21a41\\scratchpad';
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const logs = [];
  page.on('console', (msg) => { if (msg.type() === 'error') logs.push(`[error] ${msg.text()}`); });
  page.on('pageerror', (err) => logs.push('pageerror: ' + err.message));

  await page.goto('http://localhost:5177/');
  await page.waitForSelector('text=SPATIAL HUB');
  await page.click('button:has-text("Charger une démo")');
  await page.waitForSelector('text=Dossiers');
  await page.waitForTimeout(4000);

  const canvas = await page.$('canvas');
  const box = await canvas.boundingBox();
  await page.mouse.click(box.x + 700, box.y + 450); // root planet center
  await page.waitForTimeout(2200);
  await page.screenshot({ path: `${shotDir}/d3_travel_focus.png` });

  // Teleport via sidebar tree row click ("public")
  await page.click('text=public');
  await page.waitForTimeout(2200);
  await page.screenshot({ path: `${shotDir}/d4_sidebar_teleport.png` });

  console.log('LOGS:\n' + logs.join('\n'));
  await browser.close();
})();
