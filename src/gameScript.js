import { waitForDawn } from "./dawn.js"

function preloadScript(document, src) {
    const link = document.createElement("link")
    if (!link.relList?.supports?.("preload")) {
        return Promise.resolve()
    }

    return new Promise((resolve) => {
        link.rel = "preload"
        link.as = "script"
        link.href = src
        link.onload = link.onerror = () => resolve()
        document.head.appendChild(link)
    })
}

export async function prepareGameScript(
    document,
    info,
    splashReady,
    dawnPromise,
) {
    const script = document.createElement("script")
    script.src = `${info.staticRoot}/game.js`
    const downloaded = preloadScript(document, script.src)

    await splashReady
    // Give Dawn the whole download. If Dawn wins, inserting the script will reuse the in-flight preload.
    await Promise.race([downloaded, dawnPromise])
    const dawn = await waitForDawn(dawnPromise)
    return { script, dawn }
}

export function sendGameInfo(contentWindow, loaderElement, info) {
    if (!loaderElement.contentWindow) {
        return false
    }
    if (info.error) {
        contentWindow.trigger("error", info.error)
        return false
    }

    contentWindow.trigger("info", info)
    // An info listener can close the game before we post to the splash.
    if (!loaderElement.contentWindow) {
        return false
    }
    loaderElement.contentWindow.postMessage(JSON.stringify(info), "*")
    return true
}
