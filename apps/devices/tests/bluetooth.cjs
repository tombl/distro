// Reads and subscribes to a fake Bluetooth LE device with btgatt-client, in Chromium.
const { launch, shot } = require("./page.cjs");
(async () => {
  const { browser, page, text, sh } = await launch(process.argv[2]);
  await page.click("[data-kind=bluetooth] [data-connect=fake]");
  await page.waitForSelector("[data-kind=bluetooth] .try");
  await page.click("[data-kind=bluetooth] .try >> nth=1");
  await page.waitForTimeout(2500);
  for (const l of ["read-value 0x0009", "read-value 0x000c", "register-notify 0x0003"]) {
    await page.keyboard.type(l + "\n", { delay: 20 });
    await page.waitForTimeout(400);
  }
  await page.waitForTimeout(1200);
  await page.screenshot({ path: shot("bluetooth-fake.png") });
  console.log((await text()).split("\n").slice(-25).join("\n"));
  await page.click("[data-kind=bluetooth] button:has-text('Remove')");
  await page.waitForTimeout(800);
  console.log(
    "status:",
    await page.textContent("[data-kind=bluetooth] .status"),
    (await text()).split("\n").slice(-4),
  );
  await browser.close();
})();
