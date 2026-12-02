// The GitFolio window (manage.html): its sections and the setup.

// A time of day: hour and minute stepped up and down, AM or PM chosen, rather than the system's field,
// whose AM/PM turns with its arrows unseen. hhmm() gives it as gitfolio takes it: "HH:MM", 24-hour.
function timeInput(hhmm, changed = () => {}) {
  let [h, m] = hhmm.split(":").map(Number);
  const hour = el("span", "num"), minute = el("span", "num"), am = el("button", "", t("AM")), pm = el("button", "", t("PM"));
  const draw = () => {
    hour.textContent = String(h % 12 || 12);
    minute.textContent = String(m).padStart(2, "0");
    am.className = h < 12 ? "on" : "";
    pm.className = h < 12 ? "" : "on";
  };
  const arrow = (text, change) => Object.assign(el("button", "", text), { onclick: () => (change(), draw(), changed()) });
  const stepper = (shown, up, down) => el("div", "stepper", arrow("▲", up), shown, arrow("▼", down));
  // The hour turns within its half of the day: AM or PM is chosen apart.
  am.onclick = () => (h %= 12, draw(), changed());
  pm.onclick = () => (h = (h % 12) + 12, draw(), changed());
  const box = el("div", "time",
    stepper(hour, () => (h = (h % 12 + 1) % 12 + (h >= 12 ? 12 : 0)), () => (h = (h % 12 + 11) % 12 + (h >= 12 ? 12 : 0))),
    el("span", "num", ":"),
    stepper(minute, () => (m = (m + 5) % 60), () => (m = (m + 55) % 60)),
    el("div", "ampm", am, pm));
  draw();
  return Object.assign(box, { hhmm: () => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}` });
}

function codeInput(length) {
  return Object.assign(input("text", "0".repeat(length ?? 6)), { inputMode: "numeric", autocomplete: "one-time-code", maxLength: length ?? 6 });
}

// ---- Parts, used by the sections and the setup ----

// Log in or sign up with a code sent by email (login --email, then --code), then onDone.
// Waits for the user at GitHub (login --github, email github): gitfolio gives a code to enter there, shown here with
// the way to GitHub, and answers once the user approved; then `done` with its answer. Cancel, or an error with Back,
// goes `back`; signupConsent (no account yet) goes to `consent` with the terms.
function atGitHub(box, args, { done, back, consent = null }) {
  const code = el("div", ""), msg = el("p", "");
  let cancelled = false;
  githubCode = (p) => {
    const copy = button(t("Copy code"), () => navigator.clipboard.writeText(p.userCode).then(() => (copy.textContent = t("Copied")), () => {}));
    code.replaceChildren(el("p", "", t("Enter this code at GitHub, then approve GitFolio there:")),
      el("div", "row", el("strong", "github-code", p.userCode), copy, button(t("Open GitHub"), () => call("open_url", { url: p.verificationUri }))));
  };
  box.replaceChildren(code, msg, el("div", "row", button(t("Cancel"), () => ((cancelled = true), call("cancel_github")))));
  progress(t("Waiting for you at GitHub…"));
  gitfolio(...args).then(done, (e) => {
    if (cancelled) return back();
    if (e.code === "signupConsent" && consent) return consent(e);
    box.replaceChildren(el("p", "", ...drawError(e)), el("div", "row", button(t("Back"), back)));
  }).finally(() => ((githubCode = null), progress()));
}

function loginForm(onDone) {
  const box = el("div", "");
  const email = input("email", "you@example.com");
  const msg = el("p", "");
  const start = () => box.replaceChildren(
    // GitHub first: one approval there logs in or signs up, and verifies its emails
    el("div", "row", button(t("Continue with GitHub"), () => github([]))),
    el("p", "", t("Log in or sign up to aline.team with a code sent by email.")),
    el("div", "row", email, button(t("Send code"), () => act(msg, send)),
      // a code sent already, as by an AI tool through GitFolio, which leaves it to be entered here
      button(t("I have a code"), () => codeStep({ email: email.value.trim(), accountExists: true }))), msg);
  // No account for the GitHub email yet: the terms agreed to first, then GitHub again, signing up.
  const github = (signup) => atGitHub(box, ["login", "--github", ...signup], { done: onDone, back: start, consent: (e) => {
    const agree = checkbox(), notify = checkbox(), msg = el("p", "");
    box.replaceChildren(el("p", "pre dim", e.signupNotice ?? ""), label(agree, t("I agree, and sign up")), e.notifyQuestion ? label(notify, e.notifyQuestion) : "",
      el("div", "row", button(t("Back"), start), button(t("Sign up with GitHub"), () => (agree.checked
        ? github(["--signup", ...(notify.checked ? ["--notify"] : [])]) : msg.replaceChildren(t("Agree to the terms above to sign up."))))), msg);
  } });
  start();
  async function send() {
    try {
      codeStep(await gitfolio("login", "--email", email.value.trim()));
    } catch (e) {
      if (e.code !== "alreadyLoggedIn") throw e;
      await onDone();
    }
  }
  // An email without an account is signed up only with the user's agreement to aline.team's terms. A code sent
  // elsewhere is first tried as a login: without an account, gitfolio says so (signupConsent) with the terms, and
  // the step asks for the agreement, the code kept.
  function codeStep(r, typed = "") {
    const code = Object.assign(codeInput(r.codeLength), { value: typed }), agree = checkbox(), notify = checkbox(), msg = el("p", "");
    async function finish() {
      const args = ["login", "--email", r.email, "--code", code.value.trim()];
      if (!r.accountExists) {
        if (!agree.checked) throw { message: t("Agree to the terms above to sign up.") };
        args.push("--signup", ...(notify.checked ? ["--notify"] : []));
      }
      try {
        await gitfolio(...args);
      } catch (e) {
        if (e.code !== "signupConsent" || !r.accountExists) throw e;
        return codeStep({ ...r, accountExists: false, signupNotice: e.signupNotice, notifyQuestion: e.notifyQuestion }, code.value);
      }
      await onDone();
    }
    box.replaceChildren(
      el("p", "", r.codeLength ? t("Enter the {n}-digit code sent to {email}.", { n: r.codeLength, email: r.email }) : t("Enter the code sent to {email}.", { email: r.email })),
      ...(r.accountExists ? [] : [el("p", "pre dim", r.signupNotice ?? ""), label(agree, t("I agree, and sign up")),
        r.notifyQuestion ? label(notify, r.notifyQuestion) : ""]),
      el("div", "row", code, button(t(r.accountExists ? "Log in" : "Sign up"), () => act(msg, finish)),
        // codeExpired: too old, or wrong too many times; a new one is needed
        button(t("Send a new code"), () => act(msg, async () => codeStep(await gitfolio("login", "--email", r.email))))),
      msg);
  }
  return box;
}

// The Git author emails removed here, kept by the app: the finder never adds one back by itself. Added
// here again, it is no longer one of them.
const removedEmails = () => {
  try {
    return JSON.parse(localStorage.getItem("removedEmails")) ?? [];
  } catch {
    return []; // unreadable: as if none
  }
};
function keepRemoved(email, removed) {
  const list = removedEmails().filter((x) => x !== email.toLowerCase());
  localStorage.setItem("removedEmails", JSON.stringify(removed ? [...list, email.toLowerCase()] : list));
}

// The Git author emails (email --json): add, verify with a code, make primary, remove.
function emails() {
  const box = el("div", "");
  const draw = () => fill(box, async () => {
    const { emails } = await gitfolio("email");
    const add = input("email", t("another Git author email")), msg = el("p", "");
    const change = (...args) => act(msg, async () => {
      await gitfolio("email", ...args);
      if (args[0] === "rm" || args[0] === "add") keepRemoved(args[1], args[0] === "rm");
    }, draw);
    return [
      // One line each: the email and what it is, its buttons at the end.
      ...emails.map((e) => {
        // How aline.team takes it, as gitfolio says (verifyBy): verified (null), by a code, by the GitHub or GitLab
        // account a no-reply email belongs to linked there, or not at all.
        const by = e.verifyBy;
        return el("div", "item",
          el("span", "", e.email),
          ...[e.primary && t("primary"), e.verified && t("verified"), e.noreply && "no-reply", by === "none" && t("not taken by aline.team")]
            .filter(Boolean).map((b) => el("span", "badge", b)),
          el("div", "item-actions",
            e.primary ? "" : iconButton(ICONS.crown, t("Make primary"), () => change("primary", e.email), "primary"),
            by === "code" ? iconButton(ICONS.mail, t("Verify…"), () => verify(e.email), "verify")
              : SERVICES[by] ? iconButton(ICONS.link, t("Link your {service} account on aline.team", { service: SERVICES[by] }), () => call("open_url", { url: e.verifyUrl }), "verify") : "",
            iconButton(ICONS.close, t("Remove"), () => change("rm", e.email), "remove")));
      }),
      el("div", "row", add, iconButton(ICONS.plus, t("Add"), () => change("add", add.value.trim()))),
      // GitHub's emails at once, its no-reply one too: approved there, added and verified here
      el("div", "row", button(t("Connect GitHub"), () => atGitHub(box, ["email", "github"], { done: draw, back: draw })),
        el("span", "dim", t("Adds and verifies your GitHub account's emails at once."))),
      msg,
    ];
  });
  // The code's field at once, for one sent already (as by an AI tool through GitFolio), and a way to send one:
  // email verify sends it, or, for an email verified already, answers with the emails.
  function verify(email) {
    const code = codeInput(), msg = el("p", ""), sent = el("span", "dim", "");
    const send = async () => {
      const r = await gitfolio("email", "verify", email);
      if (r.emails) return draw();
      Object.assign(code, { maxLength: r.codeLength, placeholder: "0".repeat(r.codeLength) });
      sent.textContent = t("Sent to {email}.", { email });
    };
    box.replaceChildren(el("p", "", t("Enter the code sent to {email}, or send one first.", { email })),
      el("div", "row", button(t("Send code"), () => act(msg, send)), sent),
      el("div", "row", code, button(t("Cancel"), draw),
        button(t("Verify"), () => act(msg, () => gitfolio("email", "verify", email, "--code", code.value.trim()), draw))),
      msg);
  }
  draw();
  return box;
}

// Select all and Deselect all, over a list's [item, checkbox] pairs; then `after`.
function bulk(list, after = () => {}) {
  const all = (on) => () => (list.forEach(([, c]) => (c.checked = on)), after());
  return el("div", "row", button(t("Select all"), all(true)), button(t("Deselect all"), all(false)));
}

// Finds the repositories under the code folders and the emails in them (init --scan), and adds the
// ones chosen; then onDone.
function finder(onDone) {
  // The folders to look in: the ones gitfolio saved or suggests, and the ones picked in the system's
  // own window (Finder, File Explorer), no path to type, shown once the first search says which. Searched
  // again as soon as one is added or removed; with none left, there is nothing to search.
  let roots = [];
  const folders = el("div", ""), out = el("div", ""), msg = el("p", "");
  const changed = () => (drawFolders(), roots.length ? find(true) : (msg.replaceChildren(), out.replaceChildren(el("div", "actions", button(t("Skip"), onDone)))));
  const drawFolders = () => folders.replaceChildren(
    ...roots.map((r) => el("div", "item", el("span", "", r),
      el("div", "item-actions", iconButton(ICONS.close, t("Remove"), () => { roots = roots.filter((x) => x !== r); changed(); }, "remove")))),
    el("div", "row", button(t("Add a folder…"), async () => {
      const picked = await call("pick_folder");
      if (picked && !roots.includes(picked)) roots.push(picked), changed();
    })));
  async function find(useRoots) {
    const args = ["init", "--scan", ...(useRoots ? roots.flatMap((r) => ["--root", r]) : [])];
    // This search's own box: one started after it takes its place, and this one then shows and adds nothing.
    const box = el("div", "", el("p", "dim", "…")), latest = () => box.parentNode === out;
    out.replaceChildren(box);
    msg.replaceChildren();
    await fill(box, async () => {
      let s = await gitfolio(...args);
      if (!latest()) return [];
      // Whose commits count: the Git author emails kept (Account), and every email git uses in these
      // repositories not kept yet nor removed in Account, added at once (the user's own settings, never
      // teammates'), as init takes them by default; the verified ones first, so a first primary is one.
      // Counted again, unless gitfolio counted by just these already (none kept, none removed).
      const removed = removedEmails();
      const more = s.emails.filter((e) => !e.work && !removed.includes(e.email.toLowerCase()))
        .sort((a, b) => (b.verified ? 1 : 0) - (a.verified ? 1 : 0)).map((e) => e.email);
      // Not added: the repositories still show, counted as before, the error under them.
      const added = more.length > 0 && (await gitfolio("email", "add", ...more)
        .then(() => true, (e) => (latest() && msg.replaceChildren(...drawError(e)), false)));
      if (added && more.length < s.emails.length) s = await gitfolio(...args);
      else if (added) s.emails.forEach((e) => (e.work = true));
      if (!latest()) return [];
      roots = s.roots;
      drawFolders();
      const counted = s.emails.filter((e) => e.work).map((e) => e.email);
      // Like init: the ones with the user's commits, not collected yet.
      const repos = s.repositories.filter((r) => r.ownCommits > 0 && !r.registered).map((r) => [r, checkbox(true)]);
      // No email to tell the user's commits by (git has no user email here, none kept): asked for here, as the
      // setup has no menu to Account, then the search again.
      const own = input("email", "you@example.com");
      const addOwn = () => act(msg, async () => {
        await gitfolio("email", "add", own.value.trim());
        keepRemoved(own.value.trim(), false);
        await find(useRoots);
      });
      return [
        counted.length ? el("p", "dim", t("Commits by {emails} count as yours: change them in Account.", { emails: counted.join(", ") }))
          : s.repositories.length ? el("div", "", el("p", "", t("GitFolio cannot tell which commits are yours: git has no user email on this computer. Add the email you commit with.")),
            el("div", "row", own, iconButton(ICONS.plus, t("Add"), addOwn))) : "",
        el("h2", "", t("Repositories with your commits, not collected yet ({n})", { n: repos.length })),
        bulk(repos), el("div", "scroll", ...repos.map(([r, c]) => label(c, r.name, el("span", "dim", ` · ${t("{n} commits", { n: r.ownCommits })} · ${t("last {date}", { date: r.lastCommit })} · ${home(r.path)}`)))),
        el("div", "actions", button(t("Skip"), onDone),
          button(t("Add the chosen repositories"), () => add(repos.filter(([, c]) => c.checked).map(([r]) => r)))),
      ];
    });
  }
  async function add(list) {
    const failures = [];
    for (const [i, r] of list.entries()) {
      progress(t("Collecting {name} ({i} of {n})…", { name: r.name, i: i + 1, n: list.length }), i, list.length);
      try {
        await gitfolio("add", r.path);
      } catch (e) {
        failures.push({ name: r.name, error: e.message });
      }
    }
    progress();
    msg.replaceChildren(drawFailures(failures));
    if (!failures.length) await onDone();
  }
  find(false).then(drawFolders); // failed too: the folders, to add one and search it
  return el("div", "", el("p", "", t("Folders to look in for repositories:")), folders, out, msg);
}

// Every repository's package manager files (deps --json) in one box that scrolls, under its repository's
// name; the allowed ones are read, the others never. All chosen or none at once, saved at once: save()
// reviews the repositories whose choices changed or have new files (a review collects one again), shows
// the failures together, and says whether all went well.
function depsFiles(repos) {
  const items = repos.flatMap((r) => r.files.map((f) => [r, f, checkbox(f.state === "allowed"), el("span", "dim", f.state === "new" ? ` · ${t("new")}` : "")]));
  const msg = el("p", "");
  async function save() {
    msg.replaceChildren();
    const failures = [];
    // One after the other (they write the same files), each collected again: say which, as it takes a while.
    const changed = repos.filter((r) => items.some(([x, f, c]) => x === r && (f.state === "new" || c.checked !== (f.state === "allowed"))));
    for (const [i, r] of changed.entries()) {
      const mine = items.filter(([x]) => x === r);
      progress(t("Reading the package manager files: {i} of {n} · {name}", { i: i + 1, n: changed.length, name: r.name }), i, changed.length);
      try {
        await gitfolio("deps", "review", r.path, ...mine.flatMap(([, f, c]) => (c.checked ? ["--allow", f.path] : [])));
        // Reviewed: no longer new, and as chosen, so the next Save leaves it be.
        mine.forEach(([, f, c, mark]) => (mark.textContent = "", (f.state = c.checked ? "allowed" : "denied")));
      } catch (e) {
        failures.push({ name: r.name, error: e.message });
      }
    }
    progress();
    msg.replaceChildren(failures.length ? drawFailures(failures) : t("Saved."));
    return !failures.length;
  }
  if (!items.length) return { parts: [el("p", "dim", t("No package manager files.")), msg], save, msg };
  // A repository's own box, over its files: on when all are, half (−) when some are; it turns them all on or off.
  const shown = repos.filter((r) => r.files.length).map((r) => {
    const mine = items.filter(([x]) => x === r), box = checkbox();
    const show = () => Object.assign(box, { checked: mine.every(([, , c]) => c.checked), indeterminate: mine.some(([, , c]) => c.checked) && !mine.every(([, , c]) => c.checked) });
    box.onchange = () => (mine.forEach(([, , c]) => (c.checked = box.checked)), show());
    mine.forEach(([, , c]) => (c.onchange = show));
    show();
    return { show, part: el("section", "", label(box, el("strong", "", r.name)),
      el("div", "nested", ...mine.map(([, f, c, mark]) => label(c, f.path, mark)))) };
  });
  return {
    parts: [bulk(items.map(([, , c]) => [null, c]), () => shown.forEach((s) => s.show())),
      el("div", "scroll tall", ...shown.map((s) => s.part)),
      msg],
    save,
    msg,
  };
}

// gitfolio status <path> --json: one repository, as facts in two columns, numbers beside their words.
function drawRepo(d) {
  const n = (x) => (x ?? 0).toLocaleString();
  const most = (o) => Object.entries(o ?? {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${n(v)}`).join(" · ");
  const service = { GITHUB: "GitHub", GITLAB: "GitLab", BITBUCKET: "Bitbucket" }[d.service] ?? d.service;
  const facts = [
    ["Where", d.namespace ? [service, d.namespace].filter(Boolean).join(" · ") : t("never (no remote)")],
    ["Path", home(d.path)],
    ["Commits", t("{n}, {sent} sent", { n: n(d.commits), sent: n(d.sent) }) + (d.waiting ? ` · ${t("waiting")}` : "")],
    ["Changes", t("{f} file changes, {c} files created", { f: n(d.fileChanges), c: n(d.filesCreated) })],
    ["Lines", `+${n(d.linesAdded)} −${n(d.linesDeleted)}`],
    ["AI", [t("{n} of {total} commits", { n: n(d.aiCommits), total: n(d.commits) }), most(d.agents)].filter(Boolean).join(" · ")],
    ["Lines by language", most(d.languages) || "-"],
    ["Dependencies", d.dependencies == null ? t("off") : Object.entries(d.dependencies).map(([eco, names]) => `${eco} ${names.length}`).join(" · ") || "-"],
    ["Hooks", t(d.hooks)],
    ["Last commit", d.lastCommit || "-"],
  ];
  return [el("div", "facts", ...facts.flatMap(([k, v]) => [el("span", "dim", t(k)), el("span", "", v)]))];
}

// Asks before removing a repository, in its panel `box` (closed by `close`): what it draws there.
function confirmRemove(r, box, close) {
  const purge = checkbox(), msg = el("p", "");
  // Removed, with something to say: said in the panel, the list read again on Done.
  const said = (...words) => box.replaceChildren(el("p", "", ...words), el("div", "actions", button(t("Done"), () => go("overview"))));
  const remove = async () => {
    const done = await gitfolio("remove", r.path, ...(purge.checked ? ["--purge"] : []));
    if (done.hooksError) return said(el("span", "error", t("{name} is no longer collected, but its earlier hooks could not be put back: {error}", { name: r.name, error: done.hooksError })));
    // aline.team keeps them while another repository here sends to the same address: gitfolio deletes them
    // there only with the last one (one with no remote never sent any).
    if (purge.checked && r.namespace && !done.serverDeletionQueued) {
      return said(t("{name} is no longer collected and its commits are deleted on this computer. aline.team keeps them, as another repository here sends to the same address.", { name: r.name }));
    }
    go("overview");
  };
  return [
    el("p", "", t("Stop collecting {name} and put back the git hooks it had before?", { name: r.name })),
    label(purge, t("Also delete its collected commits, on this computer and on aline.team")),
    el("div", "actions", button(t("Cancel"), close), button(t("Remove"), () => act(msg, remove))),
    msg];
}

// ---- Sections ----

// A checkbox's setting saved as it is turned (`save` with whether it is on), then `after`; not saved, the box
// goes back to what is kept, its error in `msg`.
const saved = (box, msg, save, after) => (box.onchange = () => {
  const on = box.checked;
  act(msg, () => save(on).catch((e) => { if (box.checked === on) box.checked = !on; throw e; }), after); // turned again meanwhile: left
});

async function overview(main) {
  const s = await gitfolio("status");
  if (!s.setUp) return main.open() && go("setup");
  // The state's own lines, drawn again after Sync now from the state as it is then: the account and the mode, the
  // last sync and its failure (unless Sync now's own outcome, under them, says it), what is left to send (local
  // mode sends nothing by itself, so it only grows there), and what waits for an email to be accepted, and how
  // (status --json waiting, 0.7.0 on). Each repository's Sent too.
  const state = el("div", ""), result = el("div", ""), adding = el("div", ""), sent = new Map();
  const sentWords = (r) => (r.namespace === "" ? t("no remote") : r.waiting ? t("waiting") : String(r.sent));
  const drawState = (s, synced) => {
    const local = s.syncMode === "local";
    state.replaceChildren(
      el("p", "", `${s.account} · ${t(local ? "local mode" : "automatic")}`),
      el("p", "dim", s.lastSync ? t("Last sync {time}", { time: when(s.lastSync) }) : t("Not synced yet")),
      s.lastSyncError && !synced ? el("p", "error", s.lastSyncError) : "",
      !local && s.unsent ? el("p", "", t("{n} commits not sent yet", { n: s.unsent })) : "",
      ...drawWaiting(s.waiting ?? []));
    for (const r of s.repositories) if (sent.has(r.path)) sent.get(r.path).textContent = sentWords(r);
  };
  // The repositories, one line each, in a table that scrolls in its box under its fixed head: the counts'
  // columns as wide as their words (never cut), the name and path taking the rest, cut short (… ) only when
  // the window is narrow, whole on hover; icon buttons; details and removing open under the line.
  const rows = el("tbody", "");
  const table = el("div", "scroll tall", el("table", "repos",
    el("thead", "", el("tr", "", ...["Repository", "Commits", "Sent", "Hooks", "Last commit", ""].map((h) => el("th", { Commits: "num", Hooks: "hooks", "Last commit": "last" }[h] ?? "", h && t(h))))),
    rows));
  for (const r of s.repositories) {
    const box = el("div", "repo-box");
    // A button opens its panel under the line, and the same button closes it again. The panel asked for last
    // shows: a slower answer of one before it is let go.
    let run = 0;
    const close = () => (run++, box.replaceChildren(), delete box.dataset.open);
    const panel = (kind, parts) => async () => {
      if (box.dataset.open === kind) return close();
      box.dataset.open = kind;
      const at = ++run, kids = await parts().catch((e) => [el("p", "", ...drawError(e))]);
      if (at === run) box.replaceChildren(...kids);
    };
    const where = el("td", "where", el("strong", "", r.name), " ", el("span", "dim", home(r.path)));
    where.title = `${r.name} · ${home(r.path)}`;
    rows.append(
      el("tr", "", where,
        el("td", "num", String(r.commits)),
        sent.set(r.path, el("td", "", sentWords(r))).get(r.path),
        el("td", "hooks", t(r.hooks)),
        el("td", "last", r.lastCommit || "-"),
        el("td", "icons",
          iconButton(ICONS.info, t("Details"), panel("details", async () => drawRepo(await gitfolio("status", r.path)))),
          iconButton(ICONS.history, t("Collect again"), panel("collect", async () => drawScan(await gitfolio("scan", r.path)))),
          iconButton(ICONS.close, t("Remove…"), panel("remove", async () => confirmRemove(r, box, close))))),
      el("tr", "more", Object.assign(el("td", "", box), { colSpan: 6 })));
  }
  // Repositories with the user's commits that gitfolio found in the folders searched before, not collected yet
  // (status --json newRepositories, looked for once a day; none from a GitFolio CLI before it): each collected,
  // or ignored so that it is no longer offered. Nothing is added by itself.
  const newMsg = el("p", "");
  const found = (s.newRepositories ?? []).map((r) => el("div", "item",
    el("div", "grow", el("strong", "new", r.name), " ",
      el("span", "dim", [t("{n} commits", { n: r.ownCommits }), r.lastCommit && t("last {date}", { date: r.lastCommit }), home(r.path)].filter(Boolean).join(" · "))),
    el("div", "item-actions",
      button(t("Ignore"), () => act(newMsg, () => gitfolio("ignore", r.path), () => go("overview"))),
      button(t("Add"), () => act(newMsg, async () => {
        progress(t("Collecting {name}…", { name: r.name }));
        try {
          await gitfolio("add", r.path);
        } finally {
          progress();
        }
      }, () => go("overview"))))));
  main.replaceChildren(
    el("header", "", el("h1", "", t("Overview")), el("div", "row",
      // A sync's outcome under the state's lines, read again after it (not read: the outcome whole, its own
      // waiting ones too); the repositories' panels and a finder open under them stay as they are.
      iconButton(ICONS.sync, t("Sync now"), () => fill(result, async () => {
        const r = await gitfolio("sync");
        return gitfolio("status").then((now) => (drawState(now, true), drawSync({ ...r, waiting: [] })), () => drawSync(r));
      })), iconButton(ICONS.refresh, t("Refresh"), () => go("overview")))),
    state,
    result,
    found.length ? el("div", "", el("h2", "", t("New repositories with your commits ({n})", { n: found.length })),
      el("div", "scroll", ...found), newMsg) : "",
    el("header", "repos-head", el("h2", "", t("Repositories ({n})", { n: s.repositories.length })),
      iconButton(ICONS.plus, t("Add repositories…"), () => adding.replaceChildren(finder(() => go("overview"))))),
    table,
    adding);
  drawState(s);
}

async function general(main) {
  const on = checkbox(await call("autostart")), msg = el("p", "");
  saved(on, msg, (v) => call("set_autostart", { on: v }));
  // The language: the device's to start with; a language's name in itself.
  const lang = el("select", "");
  const chosen = await call("language");
  for (const [value, name] of [["", t("As the device is set")], ["ko", "한국어"], ["en", "English"], ["ja", "日本語"]]) {
    lang.append(Object.assign(el("option", "", name), { value, selected: value === chosen }));
  }
  lang.onchange = () => act(msg, () => call("set_language", { lang: lang.value }).catch(async (e) => {
    lang.value = (await call("language").catch(() => chosen)) ?? ""; // what is kept now: it may have been set all the same
    throw e;
  }));
  main.replaceChildren(el("h1", "", t("General")),
    el("label", "", el("span", "", t("Language")), lang),
    label(on, t("Start GitFolio when the computer starts"), el("div", "dim", t("It waits as an icon in the menu bar or the taskbar."))), msg);
}

async function account(main) {
  // The login as this computer keeps it, at once: whoami asks aline.team, and the emails below do as well.
  const { account } = await gitfolio("status");
  const msg = el("p", "");
  main.replaceChildren(el("h1", "", t("Account")), ...(account
    ? [el("p", "", t("Logged in to aline.team as {email}", { email: account })),
      el("div", "row", button(t("Log out"), () => act(msg, () => gitfolio("logout"), () => go("account")))), msg,
      el("h2", "", t("Git author emails")),
      el("p", "dim", t("Commits by any of them count as yours, and aline.team gets them all under the primary one. Verified ones merge the repositories linked to them on aline.team.")),
      emails()]
    : [loginForm(() => go("account"))]));
}

async function sync(main) {
  const [s, sch] = await Promise.all([gitfolio("status"), gitfolio("schedule")]);
  const local = s.syncMode === "local";
  const msg = el("p", "");
  const modes = [];
  const mode = (value, text, note) => {
    const r = Object.assign(input("radio"), { name: "mode", checked: (value === "local") === local });
    modes.push(r);
    // Not saved: the mode kept is the one chosen again.
    r.onchange = () => act(msg, () => gitfolio("config", "autosync", value === "local" ? "off" : "on").catch((e) => {
      modes.forEach((x) => (x.checked = x !== r));
      throw e;
    }), () => go("sync"));
    return label(r, t(text), el("div", "dim", t(note)));
  };
  const schedule = (...args) => act(msg, () => gitfolio("schedule", ...args), () => go("sync"));
  const on = Object.assign(checkbox(!!sch.schedule), { className: "switch", ariaLabel: t("Daily sync") });
  let later;
  const time = timeInput(sch.schedule || "09:00", () => on.checked && (clearTimeout(later), (later = setTimeout(() => schedule(time.hhmm()), 800))));
  saved(on, msg, (v) => gitfolio("schedule", v ? time.hhmm() : "off"), () => go("sync"));
  main.replaceChildren(
    el("h1", "", t("Sync")),
    el("h2", "", t("How commits are sent")),
    mode("automatic", "Automatic", "Sent to aline.team right after each git push."),
    mode("local", "Local", "Nothing is sent until you sync, or ask for your developer type or stack. The daily sync goes off."),
    el("h2", "", t("Daily sync")),
    local ? el("p", "dim", t("Local mode has no daily sync.")) : el("div", "",
      el("p", "dim", sch.schedule ? t("Every day at {time}, for pushes the hooks missed.", { time: sch.schedule }) : t("Off. Once a day at a set time, it sends pushes the hooks missed.")),
      el("div", "row", on, time)),
    el("h2", "", t("Last sync")),
    el("p", "", sch.lastSync ? when(sch.lastSync) : t("Not synced yet")),
    sch.lastSyncError ? el("p", "error", sch.lastSyncError) : "",
    msg);
}

async function dependencies(main) {
  const d = await gitfolio("deps"), files = depsFiles(d.repositories);
  const msg = el("p", "");
  const set = (...args) => act(msg, () => gitfolio("deps", ...args), () => go("dependencies"));
  const on = checkbox(d.on), auto = checkbox(d.auto);
  saved(on, msg, (v) => gitfolio("deps", v ? "on" : "off"), () => go("dependencies"));
  saved(auto, msg, (v) => gitfolio("deps", "auto", v ? "on" : "off"), () => go("dependencies"));
  main.replaceChildren(
    el("h1", "", t("Dependencies")),
    el("p", "dim", t("The packages your repositories use, read only from the package manager files you allow.")),
    label(on, t("Detect dependencies"), el("div", "dim", t("Turning it off deletes the dependencies collected."))),
    d.on ? label(auto, t("Also read them on scan, sync and the daily sync"), el("div", "dim", t("Pushes never read them."))) : "",
    msg,
    ...(d.on ? [el("div", "row", button(t("Find new files"), () => set("scan", "--all"))), ...files.parts,
      el("div", "actions", button(t("Save"), files.save))] : []));
}

// AI tools: what AI coding tools that use GitFolio see of each repository (config ai --json), each choice saved at
// once and its repository's line drawn again from the answer: the name they know it by, its commit messages and
// branch names, or nothing at all when it is hidden.
async function aiTools(main) {
  const { repositories } = await gitfolio("config", "ai");
  const msg = el("p", "");
  const line = (r) => {
    const box = el("div", "item");
    const draw = (r) => {
      // Not saved: the line again as it is kept, so no control shows what was not set; a name typed stays, to
      // save again.
      const save = async (...args) => draw((await gitfolio("config", "ai", args[0], r.path, ...args.slice(1))).repositories.find((x) => x.path === r.path));
      const set = (...args) => act(msg, () => save(...args).catch((e) => { draw(r); throw e; }));
      const choose = (options, value, f) => {
        const s = el("select", "");
        for (const [v, words] of options) s.append(Object.assign(el("option", "", t(words)), { value: v, selected: v === value }));
        return Object.assign(s, { disabled: r.hidden, onchange: () => f(s.value) });
      };
      const own = !["real", "anonymous"].includes(r.name);
      const other = input("text", t("a name for AI tools"), own ? r.name : "");
      const otherBox = el("span", "row", other, button(t("Save"), () => act(msg, () => save("name", other.value.trim()))));
      otherBox.hidden = !own;
      const name = choose([["real", "Its real name"], ["anonymous", "Anonymous"], ["other", "Another name"]], own ? "other" : r.name,
        (v) => (v === "other" ? (otherBox.hidden = false) : set("name", v)));
      const hidden = Object.assign(checkbox(r.hidden), { onchange: () => set(hidden.checked ? "hide" : "show") });
      const branches = Object.assign(checkbox(r.branches === "on"), { disabled: r.hidden, onchange: () => set("branches", branches.checked ? "on" : "off") });
      box.replaceChildren(
        el("div", "grow", el("strong", "", r.repository), " ", el("span", "dim", home(r.path))),
        el("div", "item-actions", label(hidden, t("Hidden from AI tools"))),
        el("div", "ai-settings" + (r.hidden ? " off" : ""),
          el("label", "", el("span", "", t("Seen as")), name, otherBox),
          el("label", "", el("span", "", t("Commit messages")), choose([["off", "None"], ["subjects", "Subjects only"], ["full", "Whole messages"]], r.messages, (v) => set("messages", v))),
          label(branches, t("Branch names"))));
    };
    draw(r);
    return box;
  };
  main.replaceChildren(
    el("h1", "", t("AI tools")),
    el("p", "dim", t("What AI coding tools such as Claude Code or Codex see of each repository when you use GitFolio with them. A hidden one they do not see at all.")),
    msg,
    repositories.length ? el("div", "scroll tall", ...repositories.map(line)) : el("p", "dim", t("No repository is collected yet.")));
}

// Privacy: what is collected and kept, as settings, like the system's Privacy & Security. The data
// policy, a document like terms, has a section of its own.
async function privacy(main) {
  const cfg = await gitfolio("config");
  const msg = el("p", ""), word = input("text", t("a customer or internal project name"));
  const config = (...args) => act(msg, () => gitfolio("config", ...args), () => go("privacy"));
  const record = checkbox(!cfg.gitHistoryOff);
  saved(record, msg, (v) => gitfolio("config", "git-history", v ? "on" : "off"), () => go("privacy"));
  const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-"); };
  const exported = el("p", "");
  const save = async () => {
    const path = await call("export", { date: today() }); // none: the user cancelled the save window
    if (path) exported.textContent = t("Saved as {path}", { path });
  };
  main.replaceChildren(
    el("h1", "", t("Privacy")),
    el("h2", "", t("Blocked words")),
    el("p", "dim", t("Replaced in everything collected, what is stored already too.")),
    el("div", "row", word, iconButton(ICONS.plus, t("Add"), () => config("mask", "add", word.value.trim()))),
    el("div", "chips", ...(cfg.mask ?? []).map((w) => el("span", "chip", w, " ", button("×", () => config("mask", "rm", w))))),
    el("h2", "", t("Git commands GitFolio runs")),
    label(record, t("Keep git's own record of them"), el("div", "dim", t("Turning it off deletes the record."))),
    el("div", "row", button(t("Open History"), () => go("history"))),
    el("h2", "", t("Everything collected")),
    el("p", "dim", t("The commits, dependencies and statistics collected on this computer, as one JSON file.")),
    el("div", "row", button(t("Export…"), () => act(exported, save))),
    exported,
    msg);
}

// History: git's own record of what GitFolio ran (gitfolio history --json, kept as Privacy sets it). Each run
// that called git is a line, newest first, opened to show its git commands; the last 20 runs, or all of them.
let historyAll = false;
async function gitHistory(main) {
  const h = await gitfolio("history", ...(historyAll ? ["--all"] : []));
  const showAll = (all) => () => ((historyAll = all), go("history"));
  main.replaceChildren(
    el("header", "", el("h1", "", t("History")), iconButton(ICONS.refresh, t("Refresh"), () => go("history"))),
    el("p", "dim", t("Each run of GitFolio that called git, newest first, with the git commands it ran, as git recorded them.")),
    ...(!h.on ? [el("p", "", t("The record is off.")), el("div", "row", button(t("Privacy"), () => go("privacy")))]
      : !h.runs.length ? [el("p", "dim", t("No git commands recorded yet."))]
      : [el("div", "scroll tall", ...[...h.runs].reverse().map((r) => el("details", "run",
          el("summary", "", `${when(r.at)}  ${r.command}`, el("span", "dim", `  · git ${r.git.length}`)),
          ...r.git.map((g) => el("div", "dim", `${g.at}  ${g.command}`))))),
        el("div", "row", el("span", "dim", t("The last {n} of {total} runs.", { n: h.runs.length, total: h.total })),
          h.runs.length < h.total ? button(t("Show all runs"), showAll(true)) : historyAll ? button(t("Show recent runs"), showAll(false)) : "")]));
}

async function policy(main) {
  const { policy } = await gitfolio("init", "--policy");
  main.replaceChildren(el("h1", "", t("Data policy")), el("p", "pre", policy.trim()));
}

// The developer type from aline.team, with an account; the tech stack, worked out on this computer, always.
async function profile(main) {
  const account = (await gitfolio("status")).account;
  const stats = el("section", ""), stack = el("section", ""), ai = el("section", "");
  const load = (refresh) => Promise.all([ // all at once: the type asks aline.team, the rest is worked out here
    account ? fill(stats, async () => drawStats(await gitfolio("stats", ...(refresh ? ["--refresh"] : []))))
      : stats.replaceChildren(el("p", "", ...drawError({ code: "loginFirst" }))),
    fill(stack, async () => {
      const u = await gitfolio("stack");
      return [drawTimeline(u), ...drawStack(u)];
    }),
    fill(ai, async () => drawAIWork(await gitfolio("work"))),
  ]);
  main.replaceChildren(el("header", "", el("h2", "", t("Developer type, from aline.team")), iconButton(ICONS.refresh, t("Refresh"), () => load(true))),
    stats, el("h2", "", t("Tech stack")), el("p", "dim", t("From the repositories on this computer.")), stack, ai);
  await load(false);
}

// Portfolio: the portfolio itself, looked at or saved (portfolioParts), then what it shows (config portfolio --json),
// kept on this computer. Each choice is saved as it is made and the page drawn again from gitfolio's answer; not
// saved, the page stays as it is kept, the error above it. The name is aline.team's unless the user writes another;
// a featured repository's key work is picked from its commit messages until the user writes their own.
async function portfolio(main) {
  let p = await gitfolio("config", "portfolio");
  const msg = el("p", ""), body = el("div", "form");
  const set = (...args) => act(msg, async () => {
    try {
      p = await gitfolio("config", "portfolio", ...args);
    } finally {
      draw(); // not saved: the page as it is kept, no field showing what was refused
    }
  });
  // A field saved when the user leaves it changed: one line, or a box of `rows` lines; at most `max` characters, as
  // gitfolio takes them (limits), its page being of a fixed size. Left empty, it is cleared.
  const field = (value, placeholder, save, { rows = 0, max = 0 } = {}) => {
    const f = rows ? Object.assign(el("textarea", ""), { rows, placeholder, value: value ?? "" }) : input("text", placeholder, value ?? "");
    if (max) f.maxLength = max;
    f.onchange = () => save(f.value.trim());
    return f;
  };
  const max = (k) => p.limits?.[k] ?? 0;
  const on = (box) => (box.checked ? "on" : "off");
  // A repository: featured, left out, or neither (in the short table); a featured one's line and key work under it.
  const repoLine = (r) => {
    const featured = Object.assign(checkbox(r.featured), { disabled: r.hidden, onchange: () => set("feature", r.path, on(featured)) });
    const hidden = Object.assign(checkbox(r.hidden), { onchange: () => set("hide", r.path, on(hidden)) });
    const works = (v) => set("works", r.path, ...v.split("\n").map((w) => w.trim()).filter(Boolean)); // none written: none shown
    return el("div", "item",
      el("div", "grow", el("strong", "", r.name), " ", el("span", "dim", `${t("{n} commits", { n: r.commits })} · ${home(r.path)}`)),
      el("div", "item-actions", label(featured, t("Featured")), label(hidden, t("Leave out"))),
      r.featured && !r.hidden ? el("div", "repo-settings",
        el("label", "", el("span", "", t("About it")), field(r.description, t("One line about the project"), (v) => set("describe", r.path, v), { max: max("description") })),
        el("label", "", el("span", "", t("Main work")), field(r.works.join("\n"), t("One per line"), works, { rows: max("worksLines") || 3 })),
        r.worksAuto ? el("p", "dim", t("Picked from your commit messages: change them as you like."))
          : el("div", "row", button(t("Pick again from commit messages"), () => set("works", r.path, "--auto")))) : "");
  };
  function draw() {
    const showAI = Object.assign(checkbox(p.showAI), { onchange: () => set("show-ai", on(showAI)) });
    body.replaceChildren(
      el("h2", "", t("About you")),
      el("label", "", el("span", "", t("Name")), field(p.name, t("Your name"), (v) => set("name", v || "--reset"), { max: max("name") }),
        // none at all (no developer type from aline.team yet, none written): neither said nor offered
        !p.name ? "" : p.nameFromAlineTeam ? el("span", "dim", t("From aline.team")) : button(t("Use the name on aline.team"), () => set("name", "--reset"))),
      el("label", "", el("span", "", t("Role")), field(p.headline, t("e.g. Backend developer"), (v) => set("headline", v), { max: max("headline") })),
      el("label", "", el("span", "", t("Introduction")), field(p.intro, t("Two or three lines about what you build."), (v) => set("intro", v), { rows: 3, max: max("intro") })),
      // A share link the user made on aline.team, for readers to check the portfolio there: aline.team's address only.
      el("label", "", el("span", "", t("aline.team link")), field(p.shareUrl, "https://…", (v) => set("share-url", v))),
      el("p", "dim note", t("A share link made on aline.team. It goes in the portfolio, for readers to check it there.")),
      label(showAI, t("Show how much AI coding tools helped")),
      el("h2", "", t("Repositories in it")),
      el("p", "dim", t("Featured ones come first, each with a line about it and its main work; the rest go in a short table.")),
      p.featuredAuto ? el("p", "dim", t("None chosen yet: the ones with the latest and most work are featured.")) : "",
      el("div", "scroll tall", ...p.repositories.map(repoLine)));
  }
  draw();
  main.replaceChildren(el("h1", "", t("Portfolio")), ...portfolioParts(),
    el("p", "dim", t("What it shows is kept on this computer.")), msg, body);
}

// work --json: how much of the user's work an AI coding tool helped with, in all and by tool, then by repository.
function drawAIWork({ total, repositories }) {
  const head = el("h2", "", t("AI in your commits"));
  if (!total.commits) return [head, el("p", "dim", t("No commits collected yet."))];
  const agents = Object.entries(total.commitsByAIAgent ?? {}).sort((a, b) => b[1] - a[1]).map(([a, n]) => `${a} ${n.toLocaleString()}`).join(" · ");
  return [head,
    el("p", "", t("An AI coding tool helped with {p}% of your {n} commits.", { p: total.withAIPercent, n: total.commits.toLocaleString() })),
    agents ? el("p", "dim", agents) : "",
    el("div", "scroll", el("div", "facts", ...repositories.flatMap((r) => [el("span", "", r.repository),
      el("span", "dim", t("{p}% of {n} commits", { p: r.withAIPercent, n: r.commits.toLocaleString() }))])))];
}

// The portfolio from the user's git history (gitfolio portfolio): its Markdown to look at, or saved where the user
// picks (save_portfolio, lib.rs) as Markdown or a PDF; what is not in it yet, said under it.
function portfolioParts() {
  const out = el("div", "");
  const missing = (r) => r.missing?.length ? el("p", "dim", t("Not in it yet: {what}.", { what: r.missing.map((m) => t({ devType: "your developer type", techStack: "your tech stack" }[m] ?? m)).join(", ") })) : "";
  const run = (f) => act(out, async () => {
    progress(t("Writing your portfolio…"));
    try {
      await f();
    } finally {
      progress();
    }
  });
  const preview = () => run(async () => {
    const r = await gitfolio("portfolio");
    out.replaceChildren(missing(r), el("div", "scroll tall", el("p", "pre", r.markdown)));
  });
  const save = (pdf) => run(async () => {
    const saved = await call("save_portfolio", { pdf });
    if (!saved) return; // the user cancelled the save window
    const r = JSON.parse(saved);
    out.replaceChildren(el("p", "", t("Saved as {path}", { path: r.path })), missing(r));
  });
  return [el("p", "dim", t("Your developer type, tech stack and repositories, in Markdown to make your own, or as a PDF.")),
    el("div", "row", button(t("Preview"), preview), button(t("Save as Markdown…"), () => save(false)), button(t("Save as PDF…"), () => save(true))),
    out];
}

// A line of About's versions: what it is and where, then, checked for a newer one on request (the
// magnifier), whether one is out, with the arrow to update when the app can: `check` answers
// {text, update}, and `update` the words of how it went.
function versionRow(name, title, where, check) {
  const msg = el("div", ""), arrow = el("span", "");
  const look = () => act(msg, async () => {
    progress(t("Checking for a newer {name}…", { name }));
    try {
      const { text, update } = await check();
      msg.replaceChildren(el("p", "dim", ...text));
      arrow.replaceChildren(update ? iconButton(ICONS.download, t("Update"), () => act(msg, async () => {
        const done = await update();
        arrow.replaceChildren();
        msg.replaceChildren(...done);
      })) : "");
    } finally {
      progress();
    }
  });
  return el("div", "item", el("div", "grow", el("div", "", title), where ? el("div", "dim", where) : "", msg),
    el("div", "item-actions", iconButton(ICONS.search, t("Check for updates"), look), arrow));
}
// A link to a web page, opened in the browser: the window stays on GitFolio.
const link = (text, url) => Object.assign(el("a", "", text), { href: url, onclick: (e) => (e.preventDefault(), call("open_url", { url })) });
// Whether a version is the newest: upToDate as gitfolio says it (none: it could not ask, offline).
const newest = (upToDate, latest) => upToDate === undefined ? t("The newest version could not be checked.")
  : upToDate ? t("The latest version.") : t("Version {v} is out.", { v: latest });

async function about(main) {
  let path, bundled, version, git, problem;
  try {
    ({ path, bundled } = await call("cli_status")); // first: known even when the GitFolio CLI cannot run
    [{ version }, git] = await Promise.all([gitfolio("version").then((v) => ({ version: v.release || v.version })), gitfolio("git")]);
  } catch (e) {
    problem = e; // one installed on its own, too old (cliTooOld): the app can still be removed
  }
  const app = await window.__TAURI__.app.getVersion();
  // GitFolio updates itself, as when it offers to (lib.rs), its download's progress at the foot; then it starts again.
  const checkApp = async () => {
    const { latest } = await call("app_update");
    return { text: [newest(!latest, latest)], update: latest && (async () => {
      try {
        await call("update_app", { text: t("Downloading GitFolio {v}…", { v: latest }) });
      } finally {
        progress();
      }
      return [];
    }) };
  };
  // A bundled GitFolio CLI comes with the app; one installed on its own is updated as the setup does.
  const checkCli = async () => {
    if (bundled) return { text: [t("It comes with GitFolio, and is updated with it.")] };
    const v = await gitfolio("version", "--latest");
    return { text: [newest(v.upToDate, v.latest)], update: v.upToDate === false && (async () => {
      const done = await updateCli();
      return done.length ? done : [el("p", "dim", t("The latest version."))];
    }) };
  };
  // git is updated where it came from, by gitfolio git update.
  const checkGit = async () => {
    const g = await gitfolio("git", "--latest");
    return { text: [newest(g.upToDate, g.latest), g.updateHint ? ` ${g.updateHint}` : ""], update: g.upToDate === false && (async () => {
      progress(t("Updating git…"));
      try {
        const r = await gitfolio("git", "update");
        // Apple's git: macOS's own updates opened, where the user goes on; none to run (manual), or nothing newer (winget): its words.
        const opened = { softwareUpdate: "Software Update opened: install what it offers, then check again.", appStore: "The App Store opened: update Xcode there, then check again." }[r.how];
        if (opened) return [el("p", "", t(opened))];
        if (!r.started) return [el("p", "", r.message ?? ""), r.url ? el("div", "row", button(t("Open the download page"), () => call("open_url", { url: r.url }))) : ""];
        return [el("p", "", el("span", "ok", "✓ "), t("git is now {v}.", { v: (await gitfolio("git")).version }))];
      } finally {
        progress();
      }
    }) };
  };
  // The app removes itself on macOS; elsewhere the system does (the installer, the package manager),
  // after GitFolio cleaned up here.
  const mac = navigator.userAgent.includes("Mac");
  const elsewhere = mac ? "" : el("p", "", t(navigator.userAgent.includes("Windows")
    ? "Then remove the app itself in Settings › Apps › Installed apps." : "Then remove the app itself with your package manager."));
  const purge = checkbox(), result = el("section", "");
  async function uninstall() {
    try {
      const r = JSON.parse(await call("uninstall", { purge: purge.checked }));
      result.replaceChildren(el("p", "", t(mac ? "GitFolio was removed." : "GitFolio's hooks, daily sync and sign-in were removed.")), elsewhere,
        drawFailures((r.repositories ?? []).filter((x) => x.error).map((x) => ({ name: x.path, error: x.error }))),
        el("div", "row", button(t("Quit"), () => call("quit"))));
    } catch (e) {
      result.replaceChildren(el("p", "", ...drawError(e)));
    }
  }
  main.replaceChildren(
    el("h1", "", t("About")),
    el("h2", "", t("Versions")),
    versionRow("GitFolio", `GitFolio ${app}`, "", checkApp),
    problem ? el("p", "", ...drawError(problem))
      : versionRow("GitFolio CLI", `GitFolio CLI ${version}`, `${path} · ${t(bundled ? "bundled with GitFolio" : "installed on its own")}`, checkCli),
    !git ? "" : git.found ? versionRow("git", `git ${git.version}`, git.path, checkGit) : el("p", "dim", t("git was not found on this computer.")),
    el("h2", "", t("License")),
    el("p", "", "© 2026 Alineteam Inc. · ", link("aline.team", "https://aline.team")),
    el("p", "dim", link("Apache License 2.0", "https://github.com/Alineteam-Inc/GitFolio-APP/blob/main/LICENSE"), " · ",
      t("The names GitFolio and aline.team, their logos and the developer type icons are not part of the license.")),
    el("p", "dim", t("Tech icons from Devicon (MIT).")),
    el("h2", "", t("Uninstall")),
    el("p", "", t(bundled
      ? mac ? "Removes the git hooks GitFolio added (putting back the ones that were there before), its daily sync and this device's sign-in, then the app."
        : "Removes the git hooks GitFolio added (putting back the ones that were there before), its daily sync and this device's sign-in."
      : mac ? "Removes the app. The GitFolio CLI installed on its own stays, with its hooks and settings." : "The GitFolio CLI installed on its own stays, with its hooks and settings.")),
    bundled ? "" : elsewhere,
    el("p", "dim", t("Your data on aline.team stays.")),
    bundled ? label(purge, t("Also delete the commits collected on this computer")) : "",
    result,
    bundled || mac ? el("div", "actions", button(t("Uninstall GitFolio"), uninstall)) : "");
}

// The first-time setup, as an installer goes: the welcome and the data policy, what GitFolio needs,
// the login, the repositories, then the end: the first sync, and what was set up. The rest is as init has it when Enter is pressed
// (automatic sync, no dependencies, no daily sync), changed later in its section, never asked here.
// A step answering null is skipped; one done by itself goes on with skip(), so Back passes it by too.
async function setup(main) {
  let updated = false, syncing; // the GitFolio CLI brought up to date once; the first sync while it runs
  const steps = [
    async (next) => {
      // The policy and what starting GitFolio does, or why they could not be read: the welcome goes on, the next
      // step says what to do. Nothing is set up without the user's agreement: declining quits, as init does.
      const text = await gitfolio("init", "--policy").then(({ policy, setupActions }) => [el("p", "pre", policy.trim()), setupActions ? el("p", "pre", setupActions.trim()) : ""],
        (e) => [el("p", "", ...drawError(e))]);
      return [el("h1", "", t("Welcome to GitFolio")), el("div", "scroll tall", ...text),
        el("div", "actions", button(t("Decline and quit"), () => call("quit")), button(t("Agree and continue"), next))];
    },
    // GitFolio's two needs, in the order they are installed: git, then gitfolio for git hooks, linked
    // for them by itself. Both there, the step is skipped; only git, the system's own install, waits for
    // the user: its button at the page's foot, Check again on its left.
    async (next, skip) => {
      const box = el("div", ""), bar = el("div", "actions"), msg = el("div", "");
      // gitfolio starts git's own installer (macOS, Windows with winget), or says how (manual).
      const installGit = async () => {
        const r = await gitfolio("git", "install");
        if (r.how === "manual") {
          return msg.replaceChildren(el("p", "", r.message ?? ""),
            r.url ? el("div", "row", button(t("Open the download page"), () => call("open_url", { url: r.url }))) : "");
        }
        if (r.how === "xcodeSelect") return msg.replaceChildren(el("p", "", t("Follow the installer that opened, then check again.")));
        await again(); // winget is done, or git was there already
      };
      // A GitFolio CLI installed on its own, which git hooks run, is first brought to the newest release, once
      // in a setup: GitFolio needs one new enough, and a computer should have one version.
      async function update() {
        updated = true;
        box.replaceChildren(msg);
        await fill(msg, updateCli);
      }
      // Whether both are there and the update said nothing; if not, what is missing or what it said, drawn.
      async function check() {
        if (!updated) await update();
        else msg.replaceChildren();
        try {
          const git = await gitfolio("git");
          let cli = await call("cli_status");
          if (git.found && !cli.installed) {
            await call("install_cli");
            cli = await call("cli_status");
          }
          if (git.found && cli.installed && !msg.textContent) return true;
          const ver = await gitfolio("version");
          const need = (n, name, what, ok, todo) => el("section", "",
            el("h2", "", `${n}. ${name}`), el("p", "", el("span", ok ? "ok" : "error", ok ? "✓ " : "✗ "), what), ok ? "" : todo);
          box.replaceChildren(
            el("p", "", t("GitFolio needs two things on this computer, installed in this order.")),
            need(1, git.found ? `git ${git.version}` : "git", t("Reads your commits."), git.found, el("p", "dim", t("git was not found on this computer."))),
            need(2, `GitFolio CLI ${ver.release || ver.version}`, t(cli.bundled
              ? "Collects your commits in the background when you push, through git hooks. It comes with GitFolio."
              : "Collects your commits in the background when you push, through git hooks. The one installed on this computer is used."),
            cli.installed, git.found ? "" : el("p", "dim", t("Install git first."))),
            msg);
          bar.replaceChildren(button(t("Check again"), again), !git.found ? button(t("Install git"), () => act(msg, installGit))
            : cli.installed ? button(t("Continue"), skip) : ""); // skip: on the way back, this step says nothing again
        } catch (e) {
          box.replaceChildren(el("p", "", ...drawError(e, msg)));
          bar.replaceChildren(button(t("Check again"), again));
        }
        return false;
      }
      const again = async () => (await check()) && skip();
      return (await check()) ? null : [el("h1", "", t("Before you start")), box, bar];
    },
    async (next) => ((await gitfolio("whoami")).loggedIn ? null : [el("h1", "", t("Log in or sign up")), loginForm(next)]),
    async (next) => [el("h1", "", t("Choose the repositories to collect")), finder(next)],
    // Whether commits go to aline.team by themselves: local mode unless the user chooses automatic, as init asks.
    async (next) => {
      let chosen = (await gitfolio("status")).syncMode === "local" ? "off" : "on";
      const msg = el("p", "");
      const choice = (value, text, note) => label(Object.assign(input("radio"), { name: "autosync", checked: value === chosen, onchange: () => (chosen = value) }),
        t(text), el("div", "dim", t(note)));
      return [el("h1", "", t("How commits are sent")),
        choice("off", "Local", "Nothing is sent on its own: only when you sync, or look up your developer type or stack."),
        choice("on", "Automatic", "Your past commits are sent right away, then after every git push."),
        msg,
        el("div", "actions", button(t("Continue"), () => act(msg, () => gitfolio("config", "autosync", chosen), next)))];
    },
    // The end, always: the first sync, by itself as init does (none in local mode or with nothing to send),
    // its progress at the foot and then what it sent; what was set up without asking, and that each is the
    // user's to turn on or off. Done once the sync is.
    async (next) => {
      const [s, cfg] = await Promise.all([gitfolio("status"), gitfolio("config")]);
      const result = el("div", ""), bar = el("div", "actions");
      const done = () => bar.append(button(t("Done"), next));
      if (s.syncMode === "local" || !s.unsent) done();
      else {
        const run = (syncing ??= gitfolio("sync").finally(() => (syncing = null))); // one at a time: back here, the same one
        result.append(el("p", "dim", "…"));
        fill(result, async () => drawSync(await run)).then(done);
      }
      const settings = [
        ["Sync", cfg.autoSyncOff ? t("Local") : `${t("Automatic")} · ${t("Sent to aline.team right after each git push.")}`],
        ["Dependencies", t(cfg.deps ? "on" : "off")],
        ["Daily sync", cfg.schedule ? t("Every day at {time}, for pushes the hooks missed.", { time: cfg.schedule }) : t("off")],
        ["AI tools", t("A repository's name only, unless you show more in AI tools.")],
      ];
      return [el("h1", "", t("GitFolio is set up")), result,
        el("h2", "", t("Settings")),
        el("div", "facts", ...settings.flatMap(([k, v]) => [el("span", "dim", t(k)), el("span", "", v)])),
        el("p", "dim", t("What your portfolio collects is up to you: change each of these at any time in Sync, Dependencies and AI tools.")),
        bar];
    },
  ];
  let i = 0, shows = 0;
  const shown = []; // the steps shown before this one, for Back: skipped ones are not gone back to
  const skip = () => (++i < steps.length ? show() : go("overview"));
  const next = () => (shown.push(i), skip());
  const back = () => ((i = shown.pop()), show());
  // A step goes on (next, skip) and is drawn only while it is the one being shown: not after Back, nor
  // a second time, as when Check again and Install git both finish, nor once another section is open.
  async function show() {
    const at = ++shows, live = () => at === shows && current === "setup", mine = (f) => () => live() && f();
    try {
      const parts = await steps[i](mine(next), mine(skip));
      if (!live()) return;
      if (parts === null) return skip();
      // The foot: Back always at its left, the step's own buttons (its last part when it has them) at its right.
      const own = parts.at(-1)?.className === "actions" ? parts.pop() : el("span", "");
      const foot = el("div", "actions foot", shown.length ? button(t("Back"), back) : el("span", ""), own);
      main.replaceChildren(el("p", "dim", t("Setup · step {i} of {n}", { i: i + 1, n: steps.length })), ...parts, foot);
    } catch (e) {
      if (live()) main.replaceChildren(el("p", "", ...drawError(e)), el("div", "row", button(t("Try again"), show)));
    }
  }
  await show();
}

const SECTIONS = { overview, general, account, sync, dependencies, privacy, ai: aiTools, history: gitHistory, profile, portfolio, policy, about };
const LABELS = { policy: "Data policy", ai: "AI tools" }; // the menu's words where they are not the section's name
const goTo = (section) => go(section); // where an error is solved (app.js)

// Opens a section. Each is given the page as its own: it draws there only while it is the one opened last
// (open()), so a slow one, answering after the user went on, never lands on the next one's page.
let current, opened = 0;
function go(name) {
  call("cancel_github"); // a wait at GitHub ends with the page that showed it
  current = name;
  const draw = SECTIONS[name] ?? setup;
  document.body.classList.toggle("setup", draw === setup); // the setup alone, as an installer, no menu
  for (const b of $("nav").querySelectorAll("button")) b.classList.toggle("on", b.dataset.section === name);
  const at = ++opened, open = () => at === opened;
  const main = { open, replaceChildren: (...kids) => { if (open()) $("main").replaceChildren(...kids); } };
  main.replaceChildren(el("p", "dim", "…"));
  draw(main).catch((e) => main.replaceChildren(el("p", "", ...drawError(e))));
}

function drawNav() {
  $("nav").replaceChildren(...Object.keys(SECTIONS).map((name) => {
    const b = button(t(LABELS[name] ?? title(name)), () => go(name));
    b.dataset.section = name;
    return b;
  }));
  markNav();
}

// A red dot by each section with something to look at (lib.rs attention), as on the tray icon; a changed developer
// type by Profile, which shows it.
let looks = [];
function markNav() {
  for (const b of $("nav").querySelectorAll("button")) {
    const on = looks.includes(b.dataset.section) || (b.dataset.section === "profile" && looks.includes("type"));
    b.classList.toggle("dot", on);
    b.title = on ? t("Something to look at here") : "";
  }
}
ready().then(() => {
  drawNav();
  attention((a) => ((looks = a), markNav()));
  window.__TAURI__.event.listen("section", ({ payload }) => go(payload)); // from the tray (lib.rs)
  // The language set in General: the words again, where the user is.
  window.__TAURI__.event.listen("language", () => ready().then(() => (drawNav(), go(current))));
  go(window.initialSection ?? "overview");
});
