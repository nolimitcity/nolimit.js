import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"
import { prepareGameScript, sendGameInfo } from "../src/gameScript.js"

const info = { staticRoot: "https://cdn.example/games/Seamen/1.1.67" }
const decision = { status: "ok", values: { gameEditionCode: "christmas" } }

const start = (supportsPreload = true) => {
    const links = []
    const document = {
        createElement(tag) {
            return { tag, relList: { supports: () => supportsPreload } }
        },
        head: { appendChild: (link) => links.push(link) },
    }
    const splash = Promise.withResolvers()
    const dawn = Promise.withResolvers()
    const ready = prepareGameScript(document, info, splash.promise, dawn.promise)
    return { links, splash, dawn, ready }
}

test("only the shared script preloads before the splash or Dawn is ready", async () => {
    const { links, splash, dawn, ready } = start()
    assert.equal(links.length, 1)
    const [link] = links
    assert.equal(link.tag, "link")
    assert.equal(link.rel, "preload")
    assert.equal(link.as, "script")
    assert.equal(link.href, info.staticRoot + "/game.js")
    dawn.resolve(decision)
    assert.equal(await Promise.race([ready, setImmediate("pending")]), "pending")
    splash.resolve()
    const result = await ready
    assert.equal(result.dawn, decision)
    assert.equal(result.script.tag, "script")
    assert.equal(result.script.src, link.href)
})

test("a slow download leaves time for Dawn even after the splash loads", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const { links, splash, dawn, ready } = start()
    splash.resolve()
    await setImmediate()
    t.mock.timers.tick(500)
    links[0].onload()
    await setImmediate()
    t.mock.timers.tick(50)
    dawn.resolve(decision)
    assert.equal((await ready).dawn, decision)
})

test("a late response cannot change the decision after the grace period", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const { links, splash, dawn, ready } = start()
    links[0].onload()
    splash.resolve()
    await setImmediate()
    t.mock.timers.tick(100)
    const result = await ready
    dawn.resolve(decision)
    assert.equal(result.dawn.status, "timeout")
    assert.deepEqual(result.dawn.values, {})
})

test("missing preload support or a preload error still allows the ordinary script", async () => {
    for (const supported of [true, false]) {
        const { links, splash, dawn, ready } = start(supported)
        assert.equal(links.length, Number(supported))
        links[0]?.onerror()
        splash.resolve()
        dawn.resolve(decision)
        assert.equal((await ready).script.src, info.staticRoot + "/game.js")
    }
})

test("closing the game before or during info stops the handoff", () => {
    const events = []
    const splash = { contentWindow: null }
    const host = { trigger(event) { events.push(event); splash.contentWindow = null } }
    assert.equal(sendGameInfo(host, splash, info), false)
    assert.equal(sendGameInfo(host, splash, { error: "missing" }), false)
    assert.deepEqual(events, [])

    splash.contentWindow = { postMessage: () => assert.fail("stale splash") }
    assert.equal(sendGameInfo(host, splash, info), false)
    assert.deepEqual(events, ["info"])
})

test("only a live, successful info response starts the game", () => {
    const events = []
    const host = { trigger: (...args) => events.push(args) }
    const splash = { contentWindow: { postMessage: (...args) => events.push(args) } }
    assert.equal(sendGameInfo(host, splash, { error: "missing" }), false)
    assert.equal(sendGameInfo(host, splash, info), true)
    assert.deepEqual(events, [["error", "missing"], ["info", info], [JSON.stringify(info), "*"]])
})
