import assert from "node:assert/strict";
import test from "node:test";
import { GraffitiErrorForbidden } from "@graffiti-garden/api";
import { compileGraffitiObjectSchema } from "@graffiti-garden/api/utilities";
import { readSiteDocument } from "../src/utils/site-document.ts";
import {
  createSiteVersion, deleteSiteVersion, getSiteVersions,
  normalizeSiteVersions, pickVersion, siteStateSchema,
  siteVersionsSchema, sortSiteVersions,
} from "../src/utils/site-versions.ts";
import { isProtectionObject, protectionSchema, trustSchema } from "../src/utils/schemas.ts";
import { sortProtectionHistory, updateSiteProtection } from "../src/utils/protection.ts";
import { computeTrustAnnotationsByActor, trustedActors, trustActor, untrustActor } from "../src/utils/trust.ts";
import { browserHistorySchema } from "../src/browser/browser-history.ts";
import { siteChannel, siteChannels } from "../src/utils/site-channel.ts";

const session = { actor: "did:example:alice" };
function record(url, value, overrides = {}) {
  return { url, actor: session.actor, channels: ["mypage"], value, ...overrides };
}
const legacy = record("legacy", {
  activity: "Update", object: "mypage", published: new Date(200).toISOString(),
  summary: "Original", result: { media: "legacy-html" }, precededBy: [],
});
// Causality must win even when the newer writer's clock is behind.
const current = record("current", {
  action: "Publish site", "site name": "mypage", time: 100,
  changes: "Added feature", document: "current-html", "previous versions": ["legacy"],
}, { channels: [siteChannel("mypage")] });
const protection = record("protection", {
  action: "Protect site", "site name": "mypage", time: 100,
}, { channels: [siteChannel("mypage")] });
const removal = record("a-removal", {
  action: "Remove site protection", "site name": "mypage",
  "protection removed": "protection", time: "1970-01-01T01:00:00.100+01:00",
});

function publisher() {
  const posts = [];
  const graffiti = {
    async flush(url, author) {
      assert.equal(author, session);
      assert.equal(url, "uploaded-html");
    },
    async post(object, author) {
      assert.equal(author, session);
      if (object.value.file) {
        assert.deepEqual(object.channels, []);
        assert.equal(object.value.type, "text/html");
        assert.equal(await object.value.file.text(), "<h1>Hello</h1>");
        return { ...object, actor: author.actor, url: "uploaded-html" };
      }
      posts.push(object);
      return { ...object, actor: author.actor, url: "new-record" };
    },
  };
  return { graffiti, posts };
}

test("site discovery accepts old and new publications but scopes both by name", async () => {
  const matches = await compileGraffitiObjectSchema(siteVersionsSchema("mypage"));
  assert(matches(legacy));
  assert(matches(current));
  assert(!matches({ ...legacy, value: { ...legacy.value, object: "other" } }));
  assert(!matches({ ...current, value: { ...current.value, "site name": "other" } }));
  assert(!matches(protection));
  assert(!matches(record("incomplete", { action: "Publish site", "site name": "mypage" })));
});

test("independent publications sort by time across both timestamp formats", async () => {
  const matches = await compileGraffitiObjectSchema(siteVersionsSchema("mypage"));
  const later = record("later", { ...current.value, time: new Date(150).toISOString() });
  assert(matches(later));
  assert(!matches(record("invalid", { ...current.value, time: "yesterday" })));
  const versions = normalizeSiteVersions([later, current], "mypage");
  assert.deepEqual(sortSiteVersions(versions).map(version => version.url), ["later", "current"]);
});

test("mixed-format versions preserve identity, links and causal order", () => {
  const before = structuredClone(legacy);
  const normalized = normalizeSiteVersions([current, legacy, protection], "mypage");
  const sorted = sortSiteVersions(normalized);
  assert.deepEqual(sorted.map((version) => version.url), ["current", "legacy"]);
  assert.equal(sorted[1].value.document, "legacy-html");
  assert.equal(sorted[1].actor, legacy.actor);
  assert.deepEqual(sorted[0].value["previous versions"], [legacy.url]);
  assert.deepEqual(legacy, before);
  assert.equal(pickVersion(sorted, [session.actor], true).url, "current");
  assert.equal(pickVersion(sorted, [], true), null);
  assert.equal(pickVersion(sorted, [], false).url, "current");
});

test("legacy records with unrelated extra action fields still normalize safely", () => {
  const extra = { ...legacy, value: { ...legacy.value, action: "Publish site" } };
  assert.equal(normalizeSiteVersions([extra])[0].value.document, "legacy-html");
  assert.deepEqual(normalizeSiteVersions([extra], "other"), []);
});

test("one-shot discovery handles repeats and URL-only tombstones before normalization", async () => {
  const graffiti = {
    async *discover(channels, schema) {
      assert.deepEqual(channels, siteChannels("mypage"));
      const matches = await compileGraffitiObjectSchema(schema);
      assert(matches(legacy) && matches(current));
      yield { object: legacy };
      yield { object: legacy };
      yield { object: current };
      yield { tombstone: true, object: { url: current.url } };
    },
  };
  const versions = await getSiteVersions(graffiti, "mypage");
  assert.deepEqual(versions.map((version) => version.url), ["legacy"]);
  assert.equal(versions[0].value.document, "legacy-html");
});

test("publishing uses only readable fields and can reference legacy revisions", async () => {
  const { graffiti, posts } = publisher();
  await createSiteVersion(graffiti, "mypage", "<h1>Hello</h1>", normalizeSiteVersions([legacy]), "Added feature", session);
  assert.deepEqual(posts[0], {
    channels: [siteChannel("mypage")],
    value: {
      "confirm with guard": true,
      action: "Publish site", "site name": "mypage", changes: "Added feature",
      document: "uploaded-html", "previous versions": [legacy.url], time: posts[0].value.time,
    },
  });
  assert.equal(typeof posts[0].value.time, "number");
});

test("reads and deletes the file referenced by a legacy revision", async () => {
  const deleted = [];
  const graffiti = {
    async get(url, schema, options) {
      assert.equal(url, "legacy-html");
      assert.equal(options.session, session);
      const matches = await compileGraffitiObjectSchema(schema);
      const value = { file: new Blob(["HTML"]), type: "text/html" };
      assert(matches({ value }));
      assert(!matches({ value: { ...value, type: "image/png" } }));
      return { value };
    },
    async delete(url) { deleted.push(url); },
  };
  const [revision] = normalizeSiteVersions([legacy]);
  assert.equal(await readSiteDocument(graffiti, revision.value.document, session), "HTML");
  await deleteSiteVersion(graffiti, revision, session);
  assert.deepEqual(deleted, ["legacy-html", "legacy"]);
});

test("site state includes new protection alongside either publication format", async () => {
  const matches = await compileGraffitiObjectSchema(siteStateSchema("mypage"));
  for (const object of [legacy, current, protection, removal]) assert(matches(object));
  assert(!matches(record("old-protection", { activity: "Protect", object: "mypage", published: 100 })));
  assert(!matches({ ...protection, value: { ...protection.value, "site name": "other" } }));
  const { "protection removed": _, ...incomplete } = removal.value;
  assert(!matches(record("incomplete", incomplete)));
});

test("protection removal links to the specific protection and wins at equal times", async () => {
  const { graffiti, posts } = publisher();
  await updateSiteProtection(graffiti, "mypage", false, null, session);
  await updateSiteProtection(graffiti, "mypage", true, protection, session);
  const matches = await compileGraffitiObjectSchema(protectionSchema("mypage"));
  assert(posts.every((post) => matches({ ...post, actor: session.actor, url: "posted" })));
  assert(posts.every((post) => post.channels.length === 1 && post.channels[0] === siteChannel("mypage")));
  assert(posts.every(post => post.value["confirm with guard"] === true));
  assert.equal(posts[1].value["protection removed"], protection.url);
  assert(isProtectionObject(removal));
  const unrelated = record("unrelated", { ...removal.value, "protection removed": "missing" });
  const untrusted = { ...protection, actor: "did:example:mallory", url: "untrusted" };
  assert.deepEqual(
    sortProtectionHistory([protection, removal, unrelated, untrusted], [session.actor]).map((item) => item.url),
    [removal.url, protection.url],
  );
});

test("trust records match the homepage format and enforce authorship", async () => {
  const { graffiti, posts } = publisher();
  await trustActor(graffiti, "did:example:bob", session);
  assert.deepEqual(posts[0], {
    channels: [session.actor],
    value: { "confirm with guard": true, activity: "Trust", account: "did:example:bob", time: posts[0].value.time },
  });
  const trust = record("trust", { ...posts[0].value, time: new Date(100).toISOString() }, { channels: [session.actor] });
  const matches = await compileGraffitiObjectSchema(trustSchema(session.actor));
  assert(matches(trust));
  assert(!matches({ ...trust, actor: "did:example:mallory" }));
  assert(!matches(record("old", { action: "Trust editor", editor: "did:example:bob", time: 100 })));
  assert(!matches(record("incomplete", { activity: "Trust", account: "did:example:bob" })));
});

test("trust stays active while records remain and untrust deletes duplicates", async () => {
  const bob = record("bob-1", { activity: "Trust", account: "did:example:bob", time: 100 });
  const duplicate = record("bob-2", { activity: "Trust", account: "did:example:bob", time: 101 });
  const carol = record("carol", { activity: "Trust", account: "did:example:carol", time: 102 });
  const trusts = computeTrustAnnotationsByActor([bob, duplicate, carol], []);
  assert.deepEqual(trusts.get("did:example:bob"), [bob, duplicate]);
  assert.deepEqual(trustedActors(trusts, session.actor), ["did:example:bob", "did:example:carol", session.actor]);
  const bobProtection = { ...protection, actor: "did:example:bob" };
  assert.deepEqual(
    sortProtectionHistory([bobProtection], trustedActors(trusts, session.actor)),
    [bobProtection],
  );
  const deleted = [];
  await untrustActor({ async delete(object, author) {
    assert.equal(author, session);
    deleted.push(object.url);
  } }, trusts.get("did:example:bob"), session);
  assert.deepEqual(deleted, ["bob-1", "bob-2"]);
  assert.deepEqual(
    trustedActors(computeTrustAnnotationsByActor([carol], []), session.actor),
    ["did:example:carol", session.actor],
  );
  assert.deepEqual(
    sortProtectionHistory(
      [bobProtection],
      trustedActors(computeTrustAnnotationsByActor([carol], []), session.actor),
    ),
    [],
  );
  assert.deepEqual(
    trustedActors(computeTrustAnnotationsByActor([], ["did:example:bob"]), session.actor),
    ["did:example:bob", session.actor],
  );
});

test("browser history requires private, recent visits in the new format", async () => {
  const matches = await compileGraffitiObjectSchema(browserHistorySchema(100));
  const visit = record("visit", { action: "Visit site", "site address": "mypage?section=introduction", time: 100 }, { allowed: [] });
  assert(matches(visit));
  assert(matches({ ...visit, value: { ...visit.value, time: new Date(100).toISOString() } }));
  const { allowed: _, ...publicVisit } = visit;
  assert(!matches(publicVisit));
  assert(!matches({ ...visit, allowed: ["did:example:bob"] }));
  assert(!matches({ ...visit, value: { ...visit.value, time: 99 } }));
  assert(!matches({ ...visit, value: { ...visit.value, time: new Date(99).toISOString() } }));
  assert(!matches({ ...visit, value: { activity: "View", site: "mypage", published: 100 } }));
});

test("a first publication omits previous versions and reads as a history root", async () => {
  const { graffiti, posts } = publisher();
  const first = await createSiteVersion(graffiti, "newsite", "<h1>Hello</h1>", [], "Initial site", session);
  assert(!Object.hasOwn(posts[0].value, "previous versions"));
  const matches = await compileGraffitiObjectSchema(siteVersionsSchema("newsite"));
  assert(matches(first));
  assert(!matches({ ...first, value: { ...first.value, "previous versions": "invalid" } }));
  const later = record("later", { ...current.value, "site name": "newsite", "previous versions": [first.url] });
  const sorted = sortSiteVersions(normalizeSiteVersions([first, later], "newsite"));
  assert.deepEqual(sorted.map((version) => version.url), ["later", first.url]);
  // Already-published new-format records with explicit empty lists still work.
  const explicitEmpty = { ...first, value: { ...first.value, "previous versions": [] } };
  assert(matches(explicitEmpty));
  assert.equal(normalizeSiteVersions([explicitEmpty]).length, 1);
});

const stamp = { id: '["https://example.com","game"]', name: 'Game' };
for (const [name, object, schema] of [
  ['publication', current, siteStateSchema('mypage')],
  ['legacy publication format', legacy, siteStateSchema('mypage')],
  ['protection', protection, siteStateSchema('mypage')],
  ['protection removal', removal, siteStateSchema('mypage')],
  ['trust', record('trust', { activity: 'Trust', account: 'bob', time: 100 }), trustSchema(session.actor)],
]) {
  test(`${name} accepts unstamped legacy data but requires confirmation when stamped`, async () => {
    const matches = await compileGraffitiObjectSchema(schema);
    assert(matches(object));
    for (const via of [stamp, null, {}, '']) {
      const value = { ...object.value, 'via site': via };
      assert(!matches({ ...object, value }));
      assert(!matches({ ...object, value: { ...value, 'confirm with guard': false } }));
      assert(!matches({ ...object, value: { ...value, 'confirm with guard': 'true' } }));
      assert(matches({ ...object, value: { ...value, 'confirm with guard': true } }));
    }
  });
}

test('mixed results cannot bypass confirmation while narrowing decisions', () => {
  const stamped = object => ({ ...object, value: { ...object.value, 'via site': stamp } });
  assert.deepEqual(normalizeSiteVersions([stamped(current), stamped(legacy)]), []);
  assert.equal(isProtectionObject(stamped(protection)), false);
  assert.deepEqual(sortProtectionHistory([stamped(protection)], [session.actor]), []);
  assert.equal(computeTrustAnnotationsByActor([
    stamped(record('trust', { activity: 'Trust', account: 'bob', time: 100 })),
  ], []).size, 0);
  const confirmed = { ...legacy, value: { ...legacy.value, 'via site': stamp, 'confirm with guard': true } };
  const normalized = normalizeSiteVersions([confirmed])[0];
  assert.deepEqual(normalized.value['via site'], stamp);
  assert.equal(normalized.value['confirm with guard'], true);
});

test("a failed file upload is canceled before posting a version", async () => {
  const { graffiti, posts } = publisher();
  const deleted = [];
  graffiti.flush = async () => { throw new Error("Offline"); };
  graffiti.delete = async (url) => { deleted.push(url); };
  await assert.rejects(createSiteVersion(graffiti, "site", "<h1>Hello</h1>", [], "Change", session), /Offline/);
  assert.deepEqual(posts, []);
  assert.deepEqual(deleted, ["uploaded-html"]);
});

test('canceling publication removes its uploaded HTML; uncertain failures keep it', async () => {
  for (const error of [new GraffitiErrorForbidden('Canceled'), new Error('Network failure')]) {
    const deleted = [];
    await assert.rejects(createSiteVersion({
      async post({ value }) {
        if (value.file) return { url: 'uploaded-html' };
        throw error;
      },
      async flush() {},
      async delete(url) { deleted.push(url); },
    }, 'site', 'HTML', [], 'Change', session), error);
    assert.deepEqual(deleted, error instanceof GraffitiErrorForbidden ? ['uploaded-html'] : []);
  }
});
