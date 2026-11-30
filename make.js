#!/usr/bin/env -S deno run --allow-read --allow-write --allow-env --allow-net --allow-run --allow-sys
// Usage: ./make.js command. Use -l to list commands.
// This is a set of tasks for building and testing Vimium in development.
import * as fs from "@std/fs";
import * as path from "@std/path";
import * as drake from "drake";
import puppeteer from "puppeteer";
// We use a vendored version of shoulda, rather than jsr:@philc/shoulda, because shoulda.js is used
// in dom_tests.js which is loaded by Puppeteer, which doesn't have access to Deno's module system.
import * as shoulda from "./tests/vendor/shoulda.js";
import JSON5 from "json5";
import * as denoDom from "@b-fuze/deno-dom";
import * as fileServer from "@std/http/file-server";
import * as firefoxDev from "./build_scripts/firefox_dev.js";

const projectPath = new URL(".", import.meta.url).pathname;

async function shell(procName, argsArray = []) {
  // NOTE(philc): Does drake's `sh` function work on Windows? If so, that can replace this function.
  if (Deno.build.os == "windows") {
    // if win32, prefix arguments with "/c {original command}"
    // e.g. "mkdir c:\git\vimium" becomes "cmd.exe /c mkdir c:\git\vimium"
    argsArray.unshift("/c", procName);
    procName = "cmd.exe";
  }
  const command = new Deno.Command(procName, {
    args: argsArray,
    stdout: "inherit",
    stderr: "inherit",
  });
  const status = await command.output();
  if (!status.success) {
    throw new Error(`${procName} ${argsArray} exited with status ${status.code}`);
  }
}

// manifest.json holds keys for both Chrome and Firefox, so that it loads unpacked in both during
// development. These two functions return a copy of it with only the keys for one browser, for its
// store build.

function createChromeManifest(manifest) {
  manifest = structuredClone(manifest);
  const firefoxOnlyPermissions = ["clipboardRead", "clipboardWrite"];
  manifest.permissions = manifest.permissions.filter((p) => !firefoxOnlyPermissions.includes(p));
  delete manifest.background.scripts;
  delete manifest.browser_specific_settings;
  delete manifest.action.default_area;
  return manifest;
}

function createFirefoxManifest(manifest) {
  manifest = structuredClone(manifest);

  // The favicon permission is not yet supported by Firefox.
  manifest.permissions = manifest.permissions.filter((p) => p != "favicon");
  delete manifest.background.service_worker;

  // Firefox supports SVG icons.
  Object.assign(manifest, {
    "icons": {
      "16": "icons/icon.svg",
      "32": "icons/icon.svg",
      "48": "icons/icon.svg",
      "64": "icons/icon.svg",
      "96": "icons/icon.svg",
      "128": "icons/icon.svg",
    },
  });

  Object.assign(manifest.action, {
    "default_icon": "icons/action_disabled.svg",
  });

  return manifest;
}

function createSafariManifest(manifest) {
  manifest = structuredClone(manifest);
  const unsupportedPermissions = ["favicon", "search", "sessions"];
  manifest.permissions = manifest.permissions.filter((p) => !unsupportedPermissions.includes(p));
  delete manifest.background.scripts;
  delete manifest.browser_specific_settings;
  delete manifest.minimum_chrome_version;
  delete manifest.action.default_area;
  return manifest;
}

async function parseManifestFile() {
  // Chrome's manifest.json supports JavaScript comment syntax. However, the Chrome Store rejects
  // manifests with JavaScript comments in them! So here we use the JSON5 library, rather than JSON
  // library, to parse our manifest.json and remove its comments.
  return JSON5.parse(await Deno.readTextFile("./manifest.json"));
}

async function checkForCommonBuildIssues() {
  // Ensure the version number is properly formed.
  const manifest = await parseManifestFile();
  const version = manifest["version"];
  const versionRegexp = /^\d\.\d+\.\d+$/;
  if (!versionRegexp.test(version)) {
    throw new Error(`The version string "${version}" is malformed.`);
  }

  // Ensure debug logging is turned off.
  const text = await Deno.readTextFile("./lib/utils.js");
  if (!text.includes("debug: false")) {
    throw new Error(
      "It looks like debug logging is turned on in lib/utils.js. " +
        "It should be off in builds for the store.",
    );
  }
}

// Verify all files referenced in the manifest are present in dist.
async function checkFilesFromManifestArePresent(manifest, buildDir = "dist/vimium") {
  const missing = [];

  for (const file of getPathsFromManifest(manifest)) {
    const exists = await fs.exists(path.join(buildDir, file));
    if (!exists) {
      missing.push(file);
    }
  }

  if (missing.length > 0) {
    const msg = "These files are referenced in manifest.json but missing from the build:\n" +
      missing.map((f) => `  ${f}`).join("\n");
    throw new Error(msg);
  }
}

// Returns all file paths referenced in a parsed manifest object, excluding glob patterns.
function getPathsFromManifest(manifest) {
  let files = [];

  files = files.concat(Object.values(manifest.icons));

  if (manifest.background.service_worker) {
    files.push(manifest.background.service_worker);
  }

  if (manifest.background.scripts) {
    files = files.concat(manifest.background.scripts);
  }

  files.push(manifest.options_ui.page);
  files.push(manifest.action.default_popup);

  // The shape of the default_icon structure is different in Chrome vs. Firefox.
  const icon = manifest.action.default_icon;
  if (typeof icon === "string") {
    files.push(icon);
  } else {
    files = files.concat(Object.values(icon));
  }

  for (const script of manifest.content_scripts) {
    if (script.js) {
      files = files.concat(script.js);
    }
    if (script.css) {
      files = files.concat(script.css);
    }
  }

  for (const obj of manifest.web_accessible_resources) {
    for (const resource of (obj.resources)) {
      // Skip files with glob patterns.
      if (resource.includes("*")) {
        continue;
      }
      files.push(resource);
    }
  }

  if (files.some((f) => f == null)) {
    throw new Error("manifest.json is missing a path that was expected by getPathsFromManifest");
  }
  // Remove duplicates.
  return Array.from(new Set(files)).sort();
}

const buildExcludeList = [
  "*.md",
  ".*",
  "CREDITS",
  "MIT-LICENSE.txt",
  "build_scripts",
  "dist",
  "make.js",
  "deno.json",
  "deno.lock",
  // These reload scripts are used for development only and shouldn't appear in the build.
  "reload.html",
  "reload.js",
  "test_harnesses",
  "tests",
];

function rsyncBuildArgs(destDir) {
  return ["-r", ".", destDir].concat(...buildExcludeList.map((item) => ["--exclude", item]));
}

// Builds a zip file for submission to the Chrome and Firefox stores. The output is in dist/.
async function buildStorePackage() {
  await checkForCommonBuildIssues();

  const manifest = await parseManifestFile();
  const chromeManifest = createChromeManifest(manifest);
  const firefoxManifest = createFirefoxManifest(manifest);
  const rsyncOptions = rsyncBuildArgs("dist/vimium");
  const version = manifest["version"];
  const writeDistManifest = async (manifest) => {
    await Deno.writeTextFile("dist/vimium/manifest.json", JSON.stringify(manifest, null, 2));
  };
  // cd into "dist/vimium" before building the zip, so that the files in the zip don't each have the
  // path prefix "dist/vimium".
  // --filesync ensures that files in the archive which are no longer on disk are deleted. It's
  // equivalent to removing the zip file before the build.
  const zipCommand = "cd dist/vimium && zip -r --filesync ";

  await shell("rm", ["-rf", "dist/vimium"]);
  await shell("mkdir", [
    "-p",
    "dist/vimium",
    "dist/chrome-canary",
    "dist/chrome-store",
    "dist/firefox",
  ]);
  await shell("rsync", rsyncOptions);

  await checkFilesFromManifestArePresent(chromeManifest);

  // Build the Firefox / Mozilla Addons store package.
  await writeDistManifest(firefoxManifest);
  // Exclude PNG icons from the Firefox build, because we use the SVG directly.
  await shell("bash", [
    "-c",
    `${zipCommand} ../firefox/vimium-firefox-${version}.zip . -x icons/*.png`,
  ]);

  await checkFilesFromManifestArePresent(firefoxManifest);

  // Build the Chrome Store package.
  await writeDistManifest(chromeManifest);
  await shell("bash", [
    "-c",
    `${zipCommand} ../chrome-store/vimium-chrome-store-${version}.zip .`,
  ]);

  // Build the Chrome Store dev package.
  await writeDistManifest(Object.assign({}, chromeManifest, {
    name: "Vimium Canary",
    description: "This is the development branch of Vimium (it is beta software).",
  }));
  await shell("bash", [
    "-c",
    `${zipCommand} ../chrome-canary/vimium-canary-${version}.zip .`,
  ]);
}

async function buildSafariProject(bundleId) {
  await checkForCommonBuildIssues();

  // not "vimium", because macos is case-insensitive and the xcode project goes to "Vimium"
  const extensionDir = "dist/safari/extension";
  const manifest = createSafariManifest(await parseManifestFile());

  await shell("rm", ["-rf", "dist/safari"]);
  await shell("mkdir", ["-p", extensionDir]);
  await shell("rsync", rsyncBuildArgs(extensionDir));
  await Deno.writeTextFile(
    path.join(extensionDir, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );
  await checkFilesFromManifestArePresent(manifest, extensionDir);

  await shell("xcrun", [
    "safari-web-extension-converter",
    extensionDir,
    "--project-location",
    "dist/safari",
    "--app-name",
    "Vimium",
    "--bundle-identifier",
    bundleId,
    "--macos-only",
    "--copy-resources",
    "--no-open",
    "--no-prompt",
    "--force",
  ]);

  // the converter changes the app bundle id to "...Vimium", then xcode fails, so we set it back
  const convertedId = bundleId.replace(/[^.]+$/, "Vimium");
  if (convertedId != bundleId) {
    for await (const entry of fs.expandGlob("dist/safari/Vimium/Vimium.xcodeproj/project.*")) {
      if (entry.isFile) {
        const text = await Deno.readTextFile(entry.path);
        await Deno.writeTextFile(entry.path, text.replaceAll(`"${convertedId}"`, `"${bundleId}"`));
      }
    }
  }
}

async function runUnitTests() {
  // Import every test file.
  const dir = path.join(projectPath, "tests/unit_tests");
  const files = Array.from(Deno.readDirSync(dir)).map((f) => f.name).sort();
  for (const f of files) {
    if (f.endsWith("_test.js")) {
      await import(path.join(dir, f));
    }
  }

  return await shoulda.run();
}

function setupPuppeteerPageForTests(page) {
  // The "console" event emitted has arguments which are promises. To obtain the values to be
  // printed, we must resolve those promises. However, if many console messages are emitted at once,
  // resolving the promises often causes the console.log messages to be printed out of order. Here,
  // we use a queue to strictly enforce that the messages appear in the order in which they were
  // logged.
  const messageQueue = [];
  let processing = false;
  const processMessageQueue = async () => {
    while (messageQueue.length > 0) {
      const values = await Promise.all(messageQueue.shift());
      console.log(...values);
    }
    processing = false;
  };
  page.on("console", (msg) => {
    const values = msg.args().map((a) => a.jsonValue());
    messageQueue.push(values);
    if (!processing) {
      processing = true;
      processMessageQueue();
    }
  });

  page.on("error", (err) => {
    // NOTE(philc): As far as I can tell, this handler never gets executed.
    console.error(err);
  });
  // pageerror catches the same events that window.onerror would, like JavaScript parsing errors.
  page.on("pageerror", (error) => {
    // This is an arbitrary field we're writing to the page object.
    page.receivedErrorOutput = true;
    // Whatever type error is, it requires toString() to print the message.
    console.log(error.toString());
  });
  page.on("requestfailed", (request) => {
    console.log(`${request.failure().errorText} ${request.url()}`);
  });
}

// Navigates the Puppeteer `page` to `url` and invokes shoulda.run().
async function runPuppeteerTest(page, url) {
  page.goto(url);
  await page.waitForNavigation({ waitUntil: "load" });
  const success = await page.evaluate(async () => {
    return await shoulda.run();
  });
  return success;
}

drake.desc("Download and parse list of top-level domains (TLDs)");
drake.task("fetch-tlds", [], async () => {
  const suffixListUrl = "https://www.iana.org/domains/root/db";
  const response = await fetch(suffixListUrl);
  const text = await response.text();
  const doc = new denoDom.DOMParser().parseFromString(text, "text/html");
  const els = doc.querySelectorAll("span.domain.tld");
  // Each span contains a TLD, e.g. ".com". Trim off the leading period.
  const domains = Array.from(els).map((el) => el.textContent.slice(1));
  const str = domains.join("\n");
  await Deno.writeTextFile("./resources/tlds.txt", str);
});

drake.desc("Run unit tests");
drake.task("test-unit", [], async () => {
  const success = await runUnitTests();
  if (!success) {
    drake.abort("test-unit failed");
  }
});

function isPortAvailable(number) {
  try {
    const listener = Deno.listen({ port: number });
    listener.close();
    return true;
  } catch (_error) {
    return false;
  }
}

function getAvailablePort() {
  const min = 7000;
  const max = 65535;
  let count = 0;
  const getRandomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
  let port = getRandomInt(min, max);
  while (!isPortAvailable(port) && count < max - min) {
    port++;
    if (port > max) {
      port = min;
    }
    if (isPortAvailable(port)) {
      return port;
    }
    count++;
    if (count >= max - min) {
      throw new Error(`No port is available in the range ${min} - ${max}`);
    }
  }
  return port;
}

async function testDom() {
  const port = getAvailablePort();
  let served404 = false;
  const httpServer = Deno.serve({ port }, async (req) => {
    const url = new URL(req.url);
    let path = decodeURIComponent(url.pathname);
    if (path.startsWith("/")) {
      path = "." + path;
    }
    if (!(await fs.exists(path))) {
      console.error("dom-tests: requested missing file (not found):", path);
      served404 = true;
      return new Response(null, { status: 404 });
    } else {
      return fileServer.serveFile(req, path);
    }
  });

  const files = ["dom_tests.html"];
  const browser = await puppeteer.launch();
  let success = true;
  for (const file of files) {
    const page = await browser.newPage();
    console.log("Running", file);
    setupPuppeteerPageForTests(page);
    const url = `http://localhost:${port}/tests/dom_tests/${file}?dom_tests=true`;
    const result = await runPuppeteerTest(page, url);
    success = success && result;
    if (served404) {
      console.log(`${file} failed: a background or content script requested a missing file.`);
    }
    if (page.receivedErrorOutput) {
      console.log(`${file} failed: there was a page level error.`);
      success = false;
    }
    // If we close the puppeteer page (tab) via page.close(), we can get innocuous but noisy output
    // like this:
    // net::ERR_ABORTED http://localhost:43524/pages/hud_page.html?dom_tests=true
    // There's probably a way to prevent that, but as a work around, we avoid closing the page.
    // browser.close() will close all of its owned pages.
  }
  // NOTE(philc): At one point in development, I noticed that the output from Deno would suddenly
  // pause, prior to the tests fully finishing, so closing the browser here may be racy. If it
  // occurs again, we may need to add "await delay(200)".
  await browser.close();
  await httpServer.shutdown();
  if (served404 || !success) {
    drake.abort("test-dom failed.");
  }
}

drake.desc("Run DOM tests");
drake.task("test-dom", [], testDom);

drake.desc("Run unit and DOM tests");
drake.task("test", ["test-unit", "test-dom"]);

// The e2e harness is imported lazily, so that tasks which don't need it don't pay for its imports.
async function runE2ETests(testNameFilter) {
  const e2e = await import("./tests/e2e_tests/harness.js");
  const dir = path.join(projectPath, "tests/e2e_tests");
  const files = Array.from(Deno.readDirSync(dir)).map((f) => f.name).sort();
  for (const f of files) {
    if (f.endsWith("_test.js")) {
      await import(path.join(dir, f));
    }
  }
  try {
    return await shoulda.run(testNameFilter);
  } finally {
    await e2e.closeHarness();
  }
}

drake.desc("Run end-to-end tests in headless Chrome.");
drake.task("test-e2e", [], async () => {
  const success = await runE2ETests(drake.env("filter"));
  if (!success) {
    drake.abort("test-e2e failed");
  }
});

// Runs a script against the real extension using the e2e harness. This is mainly for agents
// reproducing bug reports, without first having to add a test to this repo. The script, given as
// `file=<path>`, must export a `run` function, which receives a fresh tab:
//
//   export async function run(tab, harness) {
//     await tab.load(`<a href="/fixtures/link_destination.html">link</a>`);
//     await tab.keys("f");
//     return await tab.hintMarkers();
//   }
//
// Whatever `run` returns is printed as JSON.
drake.desc("Run a script with the e2e harness and print its return value. Usage: file=<path>");
drake.task("run-test-script", [], async () => {
  const file = drake.env("file");
  if (!file) {
    drake.abort("Usage: ./make.js run-test-script file=<path to script>");
  }
  const script = await import(path.toFileUrl(path.resolve(Deno.cwd(), file)).href);
  const e2e = await import("./tests/e2e_tests/harness.js");
  try {
    const harness = await e2e.getHarness();
    const result = await script.run(await harness.newTab(), harness);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await e2e.closeHarness();
  }
});

drake.desc("Format and lint everything, applying automatic fixes");
drake.task("fix", [], async () => {
  await shell("dprint", ["fmt"]);
  await shell("deno", ["lint", "--fix"]);
});

drake.desc("Check code formatting and lint issues, without changing any files");
drake.task("check", [], async () => {
  await shell("dprint", ["check"]);
  await shell("deno", ["lint"]);
});

drake.desc(
  "Builds a zip file for submission to the Chrome and Firefox stores. The output is in dist/",
);
drake.task("package", ["write-command-listing"], async () => {
  await buildStorePackage();
});

drake.desc("Build a static version of command_listing.html, to be hosted on vimium.gihub.io");
drake.task("write-command-listing", [], async () => {
  // Run this script in a separate shell so it doesn't pollute our JS environment.
  await shell("./build_scripts/write_command_listing_page.js", []);
});

drake.desc(
  "Launches Firefox with a dev profile and Vimium installed, or reloads Vimium if it's running",
);
drake.task("run-firefox-dev", [], async () => {
  await firefoxDev.run(projectPath);
});

drake.desc(
  "Builds Vimium for Safari and generates an Xcode project for it in dist/safari. Requires macOS " +
    "and Xcode. Usage: [bundle_id=<id>]",
);
drake.task("package-safari", [], async () => {
  await buildSafariProject(drake.env("bundle_id") ?? "com.example.vimium");
});

drake.desc("Enable the git hooks in .githooks, e.g. the pre-push hook which runs `check`");
drake.task("install-hooks", [], async () => {
  await shell("git", ["config", "core.hooksPath", ".githooks"]);
});

drake.run();
