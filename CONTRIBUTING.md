# Contributing to Vimium

## Reporting a bug

File the issue [here](https://github.com/philc/vimium/issues).

## Contributing code

You'd like to fix a bug or implement a feature? Great! Before getting started, understand Vimium's
design principles and the goals of the maintainers.

### Vimium design principles

When people first start using Vimium, it provides an incredibly powerful workflow improvement and it
makes them feel awesome. Surprisingly, Vimium is applicable to a huge, broad population of people,
not just users of Vim.

In addition to power, a secondary goal of Vimium is approachability: minimizing the barriers which
prevent a new user from feeling awesome. Many of Vimium's users haven't used Vim before -- about 1
in 5 Chrome Store reviews say this -- and most people have strong web browsing habits forged from
years of browsing. Given that, it's a great experience when Vimium feels like a natural addition to
Chrome which augments, but doesn't break, the user's current browsing habits.

**Principles:**

1. **Easy to understand**. Even if you're not very familiar with Vim. The Vimium video shows you all
   you need to know to start using Vimium and feel awesome.
2. **Reliable**. The core feature set works on most sites on the web.
3. **Immediately useful**. Vimium doesn't require any configuration or doc-reading before it's
   useful. Just watch the video or hit `?`. You can transition into using Vimium piecemeal; you
   don't need to jump in whole-hog from the start.
4. **Feels native**. Vimium doesn't drastically change the way Chrome looks or behaves.
5. **Simple**. The core feature set isn't overwhelming. This principle is particularly vulnerable as
   we add to Vimium, so it requires our active effort to maintain this simplicity.
6. **Code simplicity**. Developers find the Vimium codebase relatively simple and easy to jump into.
   This allows more people to fix bugs and implement features.

### Which pull requests get merged?

**Goals of the maintainers**

The maintainers of Vimium have limited bandwidth, which influences which PRs we can review and
merge.

Our goals are generally to keep Vimium small, maintainable, and really nail the broad appeal use
cases. This is in contrast to adding and maintaining an increasing number of complex or niche
features. We recommend those live in forked repos rather than the mainline Vimium repo.

PRs we'll likely merge:

* Reflect all of the Vimium design principles.
* Are useful for lots of Vimium users.
* Have simple implementations (straightforward code, few lines of code).

PRs we likely won't:

* Violate one or more of our design principles.
* Are niche.
* Have complex implementations -- more code than they're worth.

Tips for preparing a PR:

* If you want to check with us first before implementing something big, open an issue proposing the
  idea. You'll get feedback from the maintainers as to whether it's something we'll likely merge.
* Try to keep PRs around 50 LOC or less. Bigger PRs create inertia for review.

Here's the rationale behind this policy:

* Vimium is a volunteer effort. To make it possible to keep the project up-to-date as the web and
  browsers evolve, the codebase has to remain small and maintainable.
* If the maintainers don't use a feature, and most other users don't, then the feature will likely
  get neglected.
* Every feature, particularly neglected ones, increase the complexity of the codebase and makes it
  more difficult and less pleasant to work on.
* Adding a new feature is only part of the work. Once it's added, a feature must be maintained
  forever.
* Vimium is a project which suffers from the
  [stadium model of open source](https://github.com/philc/book-notes/blob/master/engineering/working%20in%20public%20-%20nadia%20eghbal.md#the-structure-of-an-open-source-project-chap-2):
  there are many users but unfortunately few maintainers. As a result, there is bandwidth to
  maintain only a limited number of features in the main repo.

### Installing From Source

Vimium is written in Javascript. To install Vimium from source:

**On Chrome/Chromium:**

1. Navigate to `chrome://extensions`
1. Toggle into Developer Mode
1. Click on "Load Unpacked Extension..."
1. Select the Vimium directory you've cloned from Github.

**On Firefox:**

Run `./make.js run-firefox-dev`.

* It launches Firefox with a separate dev profile, and installs Vimium as a temporary add-on.
  * The profile is in `~/.local/share/vimium/firefox-dev-profile`, and persists across runs.
    * It's outside the repo, so `git clean -x` doesn't delete logins saved in it.
    * All worktrees share it.
  * Extensions you install in it from addons.mozilla.org stay installed.
* Run it again to reload Vimium after changing its code.
  * Firefox removes temporary add-ons when it quits, so running it again also reinstalls Vimium
    after a restart.
* manifest.json has keys for both Chrome and Firefox, so the same directory loads in both.
  * `./make.js package` removes the other browser's keys from each store build.

You can also load Vimium by hand:

1. Open Firefox
1. Enter "about:debugging" in the URL bar
1. Click "This Firefox" on the left side
1. Click "Load Temporary Add-on"
1. Open the Vimium directory you've cloned from Github, and select any file inside.

**On Safari (macOS):**

You need Xcode for this.

1. Run `./make.js package-safari`. It makes the extension in `dist/safari/extension` and an Xcode
   project in `dist/safari/Vimium`. You can set the bundle ID with `bundle_id=<id>`.
1. Open `dist/safari/Vimium/Vimium.xcodeproj` in Xcode, choose your team in Signing & Capabilities
   for both targets, and run the "Vimium" scheme.
1. In Safari turn on the extension in Settings > Extensions. If it's not signed, first turn on
   Develop > Allow Unsigned Extensions (Safari turns it off after every restart).

In Safari these don't work: history and bookmarks in the Vomnibar, and restoring closed tabs.

### Running the tests

Our tests use [shoulda.js](https://github.com/philc/shoulda.js) and
[Puppeteer](https://github.com/puppeteer/puppeteer). To run the tests:

1. Install [Deno](https://deno.land/) if you don't have it already. Deno 2.9+ is required.
2. `deno run -A puppeteer browsers install chrome` to install puppeteer
3. `./make.js test` to build the code and run the unit and DOM tests.
4. `./make.js test-e2e` to run the end-to-end tests.

There are three kinds of tests:

* **Unit tests** (`tests/unit_tests/`) run in Deno, with the browser's extension APIs stubbed out,
  and DOM APIs stubbed via the jsdom library. They're fast, easy to write, and are the right place
  for logic that doesn't need real implementations from a browser. E.g. URL parsing, settings,
  completers. Prefer these, if possible.
* **DOM tests** (`tests/dom_tests/`) run Vimium's content scripts in a single page in headless
  Chrome, without the rest of the extension. They suit content-script behavior within one page.
  These are harder to work with and less direct than unit tests.
* **End-to-end tests** (`tests/e2e_tests/`) load the real extension into headless Chrome, and send
  real key presses to test pages. Use them when the test needs the whole extension: the background
  page and content scripts working together, multiple frames, multiple tabs, settings, or pages with
  unusual security policies. See `tests/e2e_tests/harness.js`.

When writing a test, use the lowest layer that can reproduce the behavior; the end-to-end tests are
the slowest and should stay a small suite. Every bug fix should come with a test which fails before
the fix and passes after it.

### Formatting and linting

Install [dprint](https://dprint.dev/install/), which formats the code.

     # Checks the formatting
     ./make.js check

     # Fix issues which are automatically resolvable.
     ./make.js fix

* Enable the git hooks in a new clone: `./make.js install-hooks`. The pre-push hook runs `./make.js
  check` before every push, and refuses to push if it fails.

### Coding Style

* We generally follow the recommendations from the
  [Airbnb Javascript style guide](https://github.com/airbnb/javascript).
* When writing comments, uppercase the first letter of your sentence, and put a period at the end.
* We're currently using JavaScript language features from ES2018 or earlier. If we desire to use
  something introduced in a later version of JavaScript, we need to remember to update the minimum
  Chrome and Firefox versions required.
