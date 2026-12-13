import { baseGame } from "./info.js"

const DAWN_URL = "https://dawn.nolimitcdn.com/{ENV}/v1/{GAME}.json"
const GRACE_MS = 100
const REQUEST_TIMEOUT_MS = 1800
const ALLOWED = {
    gameEditionCode: /^[a-z0-9_]{1,64}$/,
}
const WHOLE_LANGUAGES = [
    "verbose",
    "succinct",
    "zh-Hant",
    "zh-hant",
    "pt-BR",
    "pt-br",
    "us-sweepstakes",
    "us-nonfree",
    "de-x-sweep",
]

function has(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key)
}

function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value)
}

function result(status, values) {
    return { status: status, values: values || {} }
}

export function normalizeLanguage(language) {
    const code = String(language || "en").replace(/_/g, "-")
    if (WHOLE_LANGUAGES.indexOf(code) !== -1) {
        return code.toLowerCase()
    }
    return code.substring(0, 2).toLowerCase()
}

export function normalizeOperator(operator) {
    return String(operator).toUpperCase()
}

export function makeContext(options) {
    const context = {
        game: options.game,
        language: normalizeLanguage(options.language),
    }
    if (options.operator) {
        context.operator = normalizeOperator(options.operator)
    }
    const name = isObject(options.jurisdiction)
        ? options.jurisdiction.name
        : options.jurisdiction
    const code = typeof name === "string" ? name.trim() : ""
    if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(code)) {
        context.jurisdiction = code.toUpperCase()
    }
    return context
}

function matches(match, context) {
    return Object.keys(match).every((dimension) => {
        const allowed = match[dimension]
        return (
            has(context, dimension) &&
            Array.isArray(allowed) &&
            allowed.indexOf(context[dimension]) !== -1
        )
    })
}

function applies(rule, context) {
    if (!isObject(rule) || !isObject(rule.set)) {
        return false
    }
    const match = rule.match === undefined ? {} : rule.match
    return isObject(match) && matches(match, context)
}

function setsValid(rule, key) {
    if (!has(rule.set, key)) {
        return false
    }
    const value = rule.set[key]
    return (
        value === null ||
        (typeof value === "string" && ALLOWED[key].test(value))
    )
}

export function resolveDawn(file, context) {
    if (!isObject(file) || file.v !== 1 || !Array.isArray(file.rules)) {
        return null
    }

    const rules = file.rules.filter((rule) => applies(rule, context))
    const values = {}
    for (const key of Object.keys(ALLOWED)) {
        const winner = rules.find((rule) => setsValid(rule, key))
        if (winner && winner.set[key] !== null) {
            values[key] = winner.set[key]
        }
    }
    return values
}

function editionAccess(file, context) {
    if (
        file.game !== baseGame(context.game) ||
        !context.operator ||
        !isObject(file.editionAccess)
    ) {
        return undefined
    }
    const editions = Object.keys(file.editionAccess).filter((code) => {
        const audience = file.editionAccess[code]
        if (audience === "public") {
            return !code.startsWith("operator__")
        }
        return (
            Array.isArray(audience) && audience.indexOf(context.operator) !== -1
        )
    })
    return { game: context.game, operator: context.operator, editions }
}

function fromResponse(request, context, preview) {
    try {
        if (request.status === 404) {
            return result("none")
        }
        if (request.status < 200 || request.status >= 300) {
            return result("error")
        }
        const file = JSON.parse(request.responseText)
        const values = resolveDawn(file, context)
        if (!values) {
            return result("error")
        }
        const response = preview
            ? result("skipped")
            : result(Object.keys(values).length > 0 ? "ok" : "none", values)
        response.editionAccess = editionAccess(file, context)
        return response
    } catch (_ignored) {
        return result("error")
    }
}

export function loadDawn(options) {
    if (
        options.dawnLoadPrecedence === "editionPreview" ||
        options.dawnLoadPrecedence === "override"
    ) {
        return Promise.resolve(result("skipped"))
    }
    return new Promise((resolve) => {
        try {
            const context = makeContext(options)
            const request = new XMLHttpRequest()
            request.open(
                "GET",
                DAWN_URL.replace(
                    "{ENV}",
                    String(options.environment).toLowerCase(),
                ).replace("{GAME}", baseGame(options.game)),
                true,
            )
            request.timeout = REQUEST_TIMEOUT_MS
            request.ontimeout = () => resolve(result("timeout"))
            request.onload = () => {
                resolve(
                    fromResponse(
                        request,
                        context,
                        options.dawnLoadPrecedence === "preview",
                    ),
                )
            }
            request.onerror = () => {
                resolve(result("error"))
            }
            request.send()
        } catch (_ignored) {
            resolve(result("error"))
        }
    })
}

export function waitForDawn(dawnPromise, graceMs) {
    return new Promise((resolve) => {
        const timer = setTimeout(
            () => {
                resolve(result("timeout"))
            },
            graceMs === undefined ? GRACE_MS : graceMs,
        )
        dawnPromise.then((dawn) => {
            clearTimeout(timer)
            resolve(dawn)
        })
    })
}

export function applyDawn(options, dawn) {
    try {
        if (dawn.status === "skipped" && !has(dawn, "editionAccess")) {
            options.editionAccess = undefined
        } else {
            // Kled retries an undefined grant for older loaders. A completed lookup without access is final.
            options.editionAccess = dawn.editionAccess ?? null
        }
        for (const key of Object.keys(dawn.values)) {
            options[key] = dawn.values[key]
        }
        options.dawn = dawn.status
    } catch (_ignored) {
        options.dawn = "error"
    }
}
