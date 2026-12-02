/* Checks identify() and locator() in the R console of the built app, clicking on the plot like a person.
   Needs Playwright (not a dependency of the app):  npm install --no-save playwright  &&  node tests/r-identify.js */
"use strict";
const path = require("path");
const { chromium } = require("playwright");

(async () => {
  const browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const problems = [], pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.addInitScript(() => { try { localStorage.setItem("sw-lang", "en"); } catch (e) {} });
  await page.goto("file://" + path.resolve(__dirname, "../dist/probest.html") + "#/r");

  const idle = () => page.waitForFunction(() => document.querySelector("#rStatus")?.dataset.state === "ready", null, { timeout: 120000 })
    .then(() => page.waitForTimeout(500));
  const waiting = () => page.waitForSelector("#plPick:not([hidden])", { timeout: 30000 }).then(() => page.waitForTimeout(300));
  const run = async code => { await page.fill("#conIn", code); await page.press("#conIn", "Enter"); };
  const consoleText = () => page.$eval("#conOut", e => e.innerText);
  const bar = () => page.$eval("#plPickMsg", e => e.textContent);
  /* click at a place given as fractions of the plot (x from the left, y from the bottom), plus some pixels */
  const click = async (fx, fy, dx = 0, dy = 0) => {
    const r = await page.$eval("#plCanvas", c => { const b = c.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
    await page.mouse.click(r.x + fx * r.w + dx, r.y + (1 - fy) * r.h + dy);
    await page.waitForTimeout(350);
  };
  /* where the points of the last plot are, printed by R as "AT x1 x2 … y1 y2 …" */
  const WHERE = (x, y) => `cat("AT", grconvertX(${x}, "user", "ndc"), grconvertY(${y}, "user", "ndc"), "\\n")`;
  const places = async () => {
    const v = (await consoleText()).match(/^AT (.*)$/m)[1].trim().split(/\s+/).map(Number), n = v.length / 2;
    return v.slice(0, n).map((x, i) => [x, v[n + i]]);
  };
  const check = (name, ok, detail = "") => { console.log((ok ? "ok    " : "FAIL  ") + name + (ok ? "" : "  " + detail)); if (!ok) problems.push(name); };
  const fresh = async () => { await idle(); await page.click("#conClear"); };

  await idle();

  // 1. the usual case: a plot, identify() on its own line, then code that uses the answer
  await fresh();
  await run(`plot(mtcars$wt, mtcars$mpg)\n${WHERE("mtcars$wt[1:3]", "mtcars$mpg[1:3]")}\nchosen <- identify(mtcars$wt, mtcars$mpg, labels = rownames(mtcars))\ncat("rows:", rownames(mtcars)[chosen], "\\n")`);
  await waiting();
  let at = await places();
  check("the status says R waits for clicks", (await page.$eval("#rStatus", e => e.textContent)) === "Waiting for clicks on the plot");
  check("the code after identify() waits", !/rows:/.test(await consoleText()));
  await click(...at[0], 6, 0); await click(...at[2], 0, -6);
  check("clicks are counted", /Chosen: 2\./.test(await bar()), await bar());
  await click(...at[0]);
  check("a point can't be chosen twice", /already labelled/.test(await bar()), await bar());
  await click(0.5, 0.98);
  check("a click far from every point says so", /No point near/.test(await bar()), await bar());
  await page.click("#plPickDone"); await idle();
  check("identify() returns the points clicked, and the code goes on", /^rows: Mazda RX4 Datsun 710\s*$/m.test(await consoleText()), await consoleText());
  check("the bar is gone", await page.$eval("#plPick", e => e.hidden));

  // 2. what the command printed before the call is shown once; Esc finishes
  await fresh();
  await run(`cat("before\\n"); i <- identify(mtcars$wt, mtcars$mpg); cat("after", i, "\\n")`);
  await waiting(); await click(...at[1]); await page.keyboard.press("Escape"); await idle();
  let text = await consoleText();
  check("output before the call is not repeated", (text.match(/^before$/gm) || []).length === 1 && /^after 2\s*$/m.test(text), text);

  // 3. inside a function, after random numbers: the command repeats itself exactly
  await fresh();
  await run(`set.seed(7)\nf <- function() {\n  x <- rnorm(5); plot(x); ${WHERE("1:5", "x")}\n  list(x = x, i = identify(x, n = 1))\n}\nr <- f()\nset.seed(7); cat("same numbers:", identical(r$x, rnorm(5)), "point:", r$i, "\\n")`);
  await waiting();
  check("inside a function, the bar says the command runs again", /runs again/.test(await bar()), await bar());
  at = await places(); await click(...at[3]); await idle();
  text = await consoleText();
  check("random numbers are the same when the command runs again", /^same numbers: TRUE point: 4\s*$/m.test(text), text);

  // 4. several calls in one command, with pos and order; then locator()
  await fresh();
  await run(`x <- c(1, 2, 4, 5); y <- c(2, 4, 8, 10); plot(x, y); ${WHERE("x", "y")}\nr <- list(identify(x, y, n = 1, pos = TRUE), graphics::identify(x, y, n = 1, order = TRUE)); str(r)\np <- locator(type = "o"); cat("located", round(p$x), round(p$y), "\\n")`);
  await waiting(); at = await places();
  await click(...at[0], 0, 6); await waiting(); await click(...at[1], -6, 0); await waiting();
  check("locator() has its own instructions", /mark points/.test(await bar()), await bar());
  await click(...at[2]); await click(...at[3]); await page.click("#plPickDone"); await idle();
  text = await consoleText();
  check("two identify() calls in one command, pos and order", /ind: int 1\n\s*\.\.\$ pos: int 1\n[\s\S]*ind\s*: int 2\n\s*\.\.\$ order: int 1/.test(text), text);
  check("locator() returns the places clicked", /^located 4 5 8 10\s*$/m.test(text), text);

  // 5. Stop while waiting: R keeps running, the code that waited is dropped
  await fresh();
  await run(`z <- identify(x, y)\ncat("never\\n")`);
  await waiting(); await page.click("#rStop"); await idle();
  await run(`cat("alive:", exists("z"), "\\n")`); await idle();
  text = await consoleText();
  check("Stop drops the clicks and the waiting code, R keeps running", /Stopped\./.test(text) && /alive: FALSE/.test(text) && !/^never$/m.test(text), text);

  // 6. errors still look as usual, and identify() without a plot says why
  await fresh();
  await run(`graphics.off()\nidentify(1:3)\nstop("my error")\ncat("next\\n")`); await idle();
  text = await consoleText();
  check("errors are reported as usual", /plot\.new has not been called yet/.test(text) && /Error: my error/.test(text) && /^next$/m.test(text), text);

  check("no JavaScript errors", pageErrors.length === 0, pageErrors.join(" | "));
  await browser.close();
  console.log(problems.length ? `\n${problems.length} problem(s)` : "\nAll good.");
  process.exit(problems.length ? 1 : 0);
})();
