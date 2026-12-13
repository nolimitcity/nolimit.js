import assert from "node:assert/strict"
import { test } from "node:test"
import { applyDawn, loadDawn, waitForDawn } from "../src/dawn.js"

const file = {
    v: 1,
    game: "Seamen",
    rules: [{ match: { jurisdiction: ["SE"] }, set: { gameEditionCode: "winter" } }],
    editionAccess: { christmas: "public", operator__a: ["A"], operator__b: ["B"], winter: ["A"], bad: [], operator__bad: "public" },
}

const launch = async (t, options, response = file) => {
    const original = globalThis.XMLHttpRequest
    t.after(() => { globalThis.XMLHttpRequest = original })
    globalThis.XMLHttpRequest = class {
        open() {}
        send() {
            this.status = 200
            this.responseText = JSON.stringify(response)
            this.onload()
        }
    }
    const out = { game: "SeamenDX1", operator: "a", ...options }
    applyDawn(out, await loadDawn(out))
    return out
}

test("grants are per launch and independent of the winning rule", async (t) => {
    const result = await launch(t, {})
    assert.equal(result.dawn, "none")
    assert.deepEqual(result.editionAccess, {
        game: "SeamenDX1", operator: "A", editions: ["christmas", "operator__a", "winter"],
    })
    assert.equal((await launch(t, { jurisdiction: { name: "se" } })).gameEditionCode, "winter")
})

test("ordinary previews keep their choice but still get only their own grants", async (t) => {
    const result = await launch(t, { operator: "B", dawnLoadPrecedence: "preview", jurisdiction: "SE", gameEditionCode: "operator__a" })
    assert.equal(result.gameEditionCode, "operator__a")
    assert.deepEqual(result.editionAccess.editions, ["christmas", "operator__b"])
})

test("a stale or launch-supplied grant never survives missing, skipped or invalid Dawn", async (t) => {
    const options = { editionAccess: { editions: ["winter"] } }
    for (const response of [{ ...file, game: "Other" }, { ...file, v: 2 }, { ...file, editionAccess: null }]) {
        assert.equal((await launch(t, options, response)).editionAccess, null)
    }
    assert.equal((await launch(t, { ...options, operator: undefined })).editionAccess, null)
    assert.equal((await launch(t, { ...options, dawnLoadPrecedence: "override" })).editionAccess, undefined)
    applyDawn(options, await waitForDawn(new Promise(() => {}), 0))
    assert.equal(options.editionAccess, null)
})
