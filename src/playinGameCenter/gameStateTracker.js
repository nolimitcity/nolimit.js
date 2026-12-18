import { devLog } from "./log"

const MAX_ROUNDS = 200
// Reopening the same game within this time continues the session (a refresh, a crash); later starts a new one.
const SESSION_EXPIRY_MS = 5 * 60 * 1000

function getRoundMultiplier(betAmount, winAmount) {
    if (betAmount <= 0) {
        return 0
    }
    return Math.round((winAmount / betAmount) * 100) / 100
}

export class GameStateTracker {
    /**
     * @param {Function} sendFn - Called to send a JSON-RPC message to PlayinGameCenter
     * @param {Function} onExternalLoaded - Called when the "loaded" external event fires
     */
    constructor(sendFn, onExternalLoaded, { operator, game, device } = {}) {
        this._sendFn = sendFn
        this._onExternalLoaded = onExternalLoaded
        this._device = device || "mobile"
        this._storageKey = `${operator || "unknown"}.${game || "unknown"}.playin_game_center_game_state`
        // The launched game id, version included ("SeamenDX1"): each version has its own math.
        this._mathId = game
        this.gameInfo = null
        this._sessionStartTime = null
        this._currentRoundId = null
        this._currency = null
        this._lastBalance = null
        this._lastTotalCost = 0
        this._roundInProgress = false
        this._pendingRound = null
        this._rounds = []
        // Per spin type ("NORMAL" or the booster's feature name); counted here because _rounds is capped.
        this._spinsSinceBonus = {}
        this._persistScheduled = false
        this._restore()
    }

    _persist() {
        if (this._persistScheduled) {
            return
        }
        this._persistScheduled = true
        const flush = () => {
            this._persistScheduled = false
            const bonus = this._pendingRound?.bonus
            const hasNaturalBonus = bonus && !bonus.isBought
            try {
                localStorage.setItem(
                    this._storageKey,
                    JSON.stringify({
                        savedAt: Date.now(),
                        gameInfo: this.gameInfo,
                        _sessionStartTime: this._sessionStartTime,
                        _currentRoundId: this._currentRoundId,
                        _currency: this._currency,
                        _lastBalance: this._lastBalance,
                        _lastTotalCost: this._lastTotalCost,
                        _rounds: this._rounds,
                        // Saved as already reset, so a reload before the round ends doesn't lose the bonus.
                        _spinsSinceBonus: hasNaturalBonus
                            ? {}
                            : this._spinsSinceBonus,
                    }),
                )
            } catch (_) {}
        }
        if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(flush)
        } else {
            setTimeout(flush, 0)
        }
    }

    _restore() {
        try {
            const raw = localStorage.getItem(this._storageKey)
            if (!raw) {
                return
            }
            const s = JSON.parse(raw)
            // State saved by older builds has no savedAt, so it counts as expired.
            if (
                typeof s.savedAt !== "number" ||
                Date.now() - s.savedAt > SESSION_EXPIRY_MS
            ) {
                return
            }
            this.gameInfo = s.gameInfo ?? this.gameInfo
            this._sessionStartTime =
                s._sessionStartTime ?? this._sessionStartTime
            this._currentRoundId = s._currentRoundId ?? this._currentRoundId
            this._currency = s._currency ?? this._currency
            this._lastBalance = s._lastBalance ?? this._lastBalance
            this._lastTotalCost = s._lastTotalCost ?? this._lastTotalCost
            this._rounds = s._rounds ?? this._rounds
            this._spinsSinceBonus = s._spinsSinceBonus ?? this._spinsSinceBonus
        } catch (_) {}
    }

    /** A bonus hit naturally restarts the count; a bought round says nothing about the odds, so it's skipped. */
    _countSinceBonus({ bonus, wasFeatureBuy, featureName }) {
        if (wasFeatureBuy) {
            return
        }
        if (bonus) {
            this._spinsSinceBonus = {}
            return
        }
        if (this._isResumedRound()) {
            return
        }
        const spinType = featureName || "NORMAL"
        this._spinsSinceBonus = {
            ...this._spinsSinceBonus,
            [spinType]: (this._spinsSinceBonus[spinType] ?? 0) + 1,
        }
    }

    /** A round resumed after a reload starts with a zeroBet, which doesn't say what the player bet on. */
    _isResumedRound() {
        return this._pendingRound?.betType === "zeroBet"
    }

    /** Sent before the reels stop, so it must never carry anything about the result. */
    _getRoundStartMessage() {
        const { featureName, betAmount, totalCost } = this._pendingRound
        return {
            jsonrpc: "2.0",
            method: "roundStart",
            params: {
                featureName,
                betAmount,
                totalCost: totalCost || betAmount,
            },
        }
    }

    _getSinceBonusMessage() {
        return {
            jsonrpc: "2.0",
            method: "sinceBonus",
            params: { spins: this._spinsSinceBonus },
        }
    }

    forwardEvent(event, data) {
        devLog("[Game Event]", event, data)
        const handlers = {
            info: () => {
                this.gameInfo = {
                    ...data,
                    device: this._device,
                    mathId: this._mathId,
                }
                if (!this._sessionStartTime) {
                    this._sessionStartTime = Date.now()
                }
                this._persist()
            },
            balance: () => {
                const balance = Number.parseFloat(data)
                if (!Number.isNaN(balance)) {
                    this._lastBalance = balance
                    this._persist()
                    this._sendFn({
                        jsonrpc: "2.0",
                        method: "balanceUpdate",
                        params: { balance },
                    })
                }
            },
            idle: () => {
                if (!this._roundInProgress) {
                    return
                }
                this._roundInProgress = false

                const pending = this._pendingRound
                if (!pending) {
                    return
                }

                const totalCost = pending.totalCost || pending.betAmount
                const round = {
                    roundId: this._currentRoundId || "unknown",
                    betAmount: pending.betAmount,
                    totalCost,
                    winAmount: pending.winAmount,
                    netResult: pending.winAmount - totalCost,
                    winMultiplier: getRoundMultiplier(
                        pending.betAmount,
                        pending.winAmount,
                    ),
                    balanceStart: pending.balanceStart,
                    balanceEnd: this._lastBalance,
                    currency: this._currency?.code || "USD",
                    startedAt: pending.startedAt,
                    endedAt: Date.now(),
                    isFeatureBuy: pending.isFeatureBuy,
                    isBoostedBet: pending.isBoostedBet,
                    isFreeSpin: pending.isFreeSpin,
                    mode: pending.mode,
                    featureName: pending.featureName,
                    freespinsPlayed: pending.freespinsPlayed,
                    bonus: pending.bonus,
                    replayCode: pending.replayCode || null,
                }

                this._rounds.push(round)
                if (this._rounds.length > MAX_ROUNDS) {
                    this._rounds = this._rounds.slice(-MAX_ROUNDS)
                }

                this._countSinceBonus(pending)
                this._pendingRound = null
                this._persist()

                this._sendFn({
                    jsonrpc: "2.0",
                    method: "roundEnd",
                    params: round,
                })
                this._sendFn(this._getSinceBonusMessage())
            },
            external: () => {
                if (!data?.name) {
                    return
                }

                if (data.name === "loaded") {
                    this._onExternalLoaded?.()
                    return
                }

                if (data.name === "gameRoundId") {
                    this._currentRoundId = data.data
                    return
                }

                if (data.name === "replayCode") {
                    if (this._pendingRound) {
                        this._pendingRound.replayCode = data.data || null
                    }
                    return
                }

                if (data.name === "currency") {
                    this._currency = data.data
                    this._persist()
                    this._sendFn({
                        jsonrpc: "2.0",
                        method: "currency",
                        params: data.data,
                    })
                    return
                }

                if (data.name === "betChanged") {
                    this._lastTotalCost =
                        Number.parseFloat(data.data?.totalCost) || 0
                    this._persist()
                    return
                }

                if (data.name === "bet") {
                    // Only create a new pending round on the first bet
                    // (free spin bets fire during an active round)
                    if (!this._roundInProgress) {
                        const betData = data.data || {}
                        this._roundInProgress = true
                        this._pendingRound = {
                            betAmount: Number.parseFloat(betData.bet) || 0,
                            totalCost: this._lastTotalCost,
                            betType: betData.type || "normalBet",
                            featureName: betData.featureName || null,
                            isFeatureBuy: betData.type === "featureBet",
                            wasFeatureBuy: false,
                            isBoostedBet: false,
                            isFreeSpin: false,
                            mode: "NORMAL",
                            winAmount: 0,
                            winMultiplier: 0,
                            freespinsPlayed: 0,
                            bonus: null,
                            balanceStart: this._lastBalance,
                            startedAt: Date.now(),
                            replayCode: null,
                        }
                        if (!this._isResumedRound()) {
                            this._sendFn(this._getRoundStartMessage())
                        }
                    }
                    return
                }

                if (data.name === "game") {
                    const gameData = data.data || {}
                    if (this._pendingRound) {
                        this._pendingRound.winAmount =
                            gameData.accumulatedRoundWin ?? 0
                        this._pendingRound.isBoostedBet =
                            gameData.boostedBet ??
                            this._pendingRound.isBoostedBet
                        this._pendingRound.isFeatureBuy =
                            this._pendingRound.isFeatureBuy ||
                            (gameData.wasFeatureBuy ?? false)
                        // isFeatureBuy is also true for boosters; this is the game's own flag for a bought round.
                        this._pendingRound.wasFeatureBuy =
                            this._pendingRound.wasFeatureBuy ||
                            (gameData.wasFeatureBuy ?? false)
                        // A bonus is the first time the round enters free spins. Respins and avalanches have
                        // their own modes (e.g. NORMAL_RESPIN), so they don't count as a bonus.
                        const isInBonus = gameData.mode?.includes("FREESPIN")
                        if (
                            !this._pendingRound.bonus &&
                            (isInBonus ||
                                gameData.nextMode?.includes("FREESPIN"))
                        ) {
                            this._pendingRound.bonus = {
                                mode: isInBonus
                                    ? gameData.mode
                                    : gameData.nextMode,
                                // Only known when the free spins are announced. Null if the player picks the bonus
                                // first, or if a page reload brought us in after the free spins had started.
                                spins: isInBonus
                                    ? null
                                    : gameData.freespinsLeft || null,
                                isBought: this._pendingRound.wasFeatureBuy,
                            }
                            this._persist()
                        }
                        this._pendingRound.mode =
                            gameData.mode || this._pendingRound.mode
                        this._pendingRound.freespinsPlayed =
                            gameData.freespinsPlayed ??
                            this._pendingRound.freespinsPlayed
                        this._pendingRound.isFreeSpin =
                            this._pendingRound.isFreeSpin ||
                            (gameData.mode != null &&
                                gameData.mode !== "NORMAL") ||
                            (gameData.freespinsPlayed ?? 0) > 0
                    }
                }
            },
        }

        handlers[event]?.(data)
    }

    /**
     * Returns an array of JSON-RPC messages representing current state,
     * for replay when PlayinGameCenter reconnects.
     */
    getPendingState() {
        const messages = []
        if (this._sessionStartTime) {
            messages.push({
                jsonrpc: "2.0",
                method: "sessionStart",
                params: { timestamp: this._sessionStartTime },
            })
        }
        if (this.gameInfo) {
            messages.push({
                jsonrpc: "2.0",
                method: "gameInfo",
                params: this.gameInfo,
            })
        }
        if (this._lastBalance != null) {
            messages.push({
                jsonrpc: "2.0",
                method: "balanceUpdate",
                params: { balance: this._lastBalance },
            })
        }
        if (this._currency) {
            messages.push({
                jsonrpc: "2.0",
                method: "currency",
                params: this._currency,
            })
        }
        for (const round of this._rounds) {
            messages.push({
                jsonrpc: "2.0",
                method: "roundEnd",
                params: round,
            })
        }
        messages.push(this._getSinceBonusMessage())
        if (
            this._roundInProgress &&
            this._pendingRound &&
            !this._isResumedRound()
        ) {
            messages.push(this._getRoundStartMessage())
        }
        return messages
    }
}
