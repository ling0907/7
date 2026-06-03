const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*", methods: ["GET", "POST"] }
});

app.use(express.static(path.join(__dirname, 'public')));

// 游戏常量
const CARD_TYPES = {
    NUMBER: 'number',
    BONUS: 'bonus',
    FREEZE: 'freeze',
    DRAW3: 'draw3',
    SHIELD: 'shield'
};

const WINNING_SCORE = 200;
const SEVEN_STREAK_BONUS = 15;
const SEVEN_STREAK_COUNT = 7;

// 创建卡牌堆
function createDeck() {
    const deck = [];
    
    // 数字牌 0-12 (0有1张，其他数字n有n张)
    deck.push({ type: CARD_TYPES.NUMBER, value: 0, display: '0' });
    for (let i = 1; i <= 12; i++) {
        for (let j = 0; j < i; j++) {
            deck.push({ type: CARD_TYPES.NUMBER, value: i, display: String(i) });
        }
    }
    
    // 加分卡: +2, +4, +6, +8, +10, x2 各1张
    const bonusCards = [
        { value: 2, display: '+2' },
        { value: 4, display: '+4' },
        { value: 6, display: '+6' },
        { value: 8, display: '+8' },
        { value: 10, display: '+10' },
        { value: 'x2', display: '×2' }
    ];
    bonusCards.forEach(card => {
        deck.push({ type: CARD_TYPES.BONUS, value: card.value, display: card.display });
    });
    
    // 功能卡: 冻住你了、连翻三张、护身盾牌 各3张
    const funcCards = [
        { type: CARD_TYPES.FREEZE, value: 'freeze', display: '❄️' },
        { type: CARD_TYPES.DRAW3, value: 'draw3', display: '🎴' },
        { type: CARD_TYPES.SHIELD, value: 'shield', display: '🛡️' }
    ];
    funcCards.forEach(cardType => {
        for (let i = 0; i < 3; i++) {
            deck.push({ type: cardType.type, value: cardType.value, display: cardType.display });
        }
    });
    
    return deck;
}

// 洗牌
function shuffleDeck(deck) {
    const shuffled = [...deck];
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
}

// 生成房间号
function generateRoomCode() {
    return Math.random().toString(36).substring(2, 8).toUpperCase();
}

// 游戏房间类
class GameRoom {
    constructor(code) {
        this.code = code;
        this.players = new Map();
        this.playerOrder = [];
        this.deck = [];
        this.discardPile = [];   // 弃牌堆（存放之前回合已发放的牌）
        this.round = 0;          // 大回合
        this.subRound = 0;       // 小回合
        this.state = 'waiting';
        this.currentTurnIndex = 0;
        this.currentSubTurnIndex = 0; // 当前小回合内的玩家位置
        this.gameLog = [];
        this.winner = null;
    }
    
    addPlayer(socketId, name) {
        const player = {
            id: socketId,
            name: name,
            score: 0,
            ready: false,
            roundScore: 0,
            drawnCards: [],
            drawnNumbers: [],
            consecutiveNumbers: 0,
            bonusCards: [],
            hasShield: false,
            isStand: false,
            isEliminated: false,
            isFreezed: false
        };
        this.players.set(socketId, player);
        this.playerOrder.push(socketId);
        return player;
    }
    
    removePlayer(socketId) {
        const idx = this.playerOrder.indexOf(socketId);
        if (idx !== -1) this.playerOrder.splice(idx, 1);
        this.players.delete(socketId);
    }
    
    getPlayersArray() {
        return Array.from(this.players.values());
    }
    
    getActivePlayers() {
        return this.playerOrder.map(id => this.players.get(id)).filter(p => p);
    }
    
    getCurrentPlayer() {
        if (this.playerOrder.length === 0) return null;
        return this.players.get(this.playerOrder[this.currentTurnIndex]);
    }
    
    // 获取下一个活跃玩家
    getNextActivePlayer() {
        const active = this.getActivePlayers().filter(p => !p.isStand && !p.isEliminated && !p.isFreezed);
        return active[0] || null;
    }
    
    // 检查回合是否结束（所有人都停牌或淘汰）
    isRoundEnd() {
        return this.getActivePlayers().every(p => p.isStand || p.isEliminated);
    }
    
    allPlayersReady() {
        const players = this.getPlayersArray();
        return players.length >= 3 && players.every(p => p.ready);
    }
    
    startNewRound() {
        this.round++;
        this.subRound = 1;
        this.currentTurnIndex = 0;
        this.currentSubTurnIndex = 0;
        
        // 将本轮所有已发放的牌收集到弃牌堆
        this.getPlayersArray().forEach(player => {
            if (player.drawnCards.length > 0) {
                this.discardPile.push(...player.drawnCards);
            }
        });
        
        // 始终将弃牌堆合并回牌堆，重新洗牌
        if (this.discardPile.length > 0) {
            this.deck = shuffleDeck([...this.deck, ...this.discardPile]);
            this.addLog(`回收弃牌堆 ${this.discardPile.length} 张牌，重新洗牌！`);
            this.discardPile = [];
        }
        // 如果牌堆仍然为空（理论上不应发生），创建新牌堆
        if (this.deck.length === 0) {
            this.deck = shuffleDeck(createDeck());
            this.addLog('创建新牌堆！');
        }
        
        // 重置所有玩家状态
        this.getPlayersArray().forEach(player => {
            player.roundScore = 0;
            player.drawnCards = [];
            player.drawnNumbers = [];
            player.bonusCards = [];
            player.consecutiveNumbers = 0;
            player.isStand = false;
            player.isEliminated = false;
            player.isFreezed = false;
        });
        
        this.state = 'playing';
        this.addLog(`第 ${this.round} 回合开始！`);
        
        const currentPlayer = this.getCurrentSubTurnPlayer();
        return {
            deckCount: this.deck.length,
            currentPlayerId: currentPlayer?.player?.id || null,
            subRound: this.subRound
        };
    }
    
    // 获取当前小回合需要行动的玩家
    getCurrentSubTurnPlayer() {
        const active = this.getActivePlayers().filter(p => !p.isStand && !p.isEliminated && !p.isFreezed);
        if (active.length === 0) return null;
        
        // 在小回合内，从currentSubTurnIndex开始找下一个没行动的玩家
        for (let i = 0; i < this.playerOrder.length; i++) {
            const idx = (this.currentSubTurnIndex + i) % this.playerOrder.length;
            const player = this.players.get(this.playerOrder[idx]);
            if (player && !player.isStand && !player.isEliminated && !player.isFreezed) {
                return { player, index: idx };
            }
        }
        return null;
    }
    
    // 获取当前小回合所有需要行动的玩家列表
    getSubRoundPlayers() {
        return this.getActivePlayers().filter(p => !p.isStand && !p.isEliminated && !p.isFreezed);
    }
    
    // 检查小回合是否结束（所有人都已行动）
    isSubRoundEnd() {
        const active = this.getActivePlayers().filter(p => !p.isStand && !p.isEliminated && !p.isFreezed);
        return active.length === 0;
    }
    
    // 检查大回合是否结束（所有人都停牌或淘汰）
    // isRoundEnd() 已在前面定义，此处删除重复
    
    findNextActivePlayer() {
        const players = this.getActivePlayers();
        for (let i = 0; i < players.length; i++) {
            const player = players[i];
            if (!player.isStand && !player.isEliminated && !player.isFreezed) {
                this.currentTurnIndex = this.playerOrder.indexOf(player.id);
                return true;
            }
        }
        return false;
    }
    
    // 抽牌 - 每个小回合每个玩家只能抽一张
    drawCard(playerId) {
        const current = this.getCurrentSubTurnPlayer();
        if (!current || current.player.id !== playerId) {
            return { error: '不是你的回合' };
        }
        
        const player = current.player;
        if (player.isStand || player.isEliminated) {
            return { error: '你已经停牌或被淘汰' };
        }
        
        const card = this.drawOneCard();
        if (!card) {
            return { error: '牌堆已空' };
        }
        
        player.drawnCards.push(card);
        
        let result = {
            card,
            playerId,
            playerName: player.name,
            deckCount: this.deck.length,
            roundScore: player.roundScore,
            sevenStreak: false,
            eliminated: false,
            shielded: false,
            subRoundEnd: false,
            roundEnd: false,
            nextPlayerId: null,
            subRound: this.subRound
        };
        
        switch (card.type) {
            case CARD_TYPES.NUMBER:
                if (player.drawnNumbers.includes(card.value)) {
                    if (player.hasShield) {
                        player.hasShield = false;
                        result.shielded = true;
                        const idx = player.drawnCards.findIndex(
                            c => c.type === CARD_TYPES.NUMBER && c.value === card.value
                        );
                        if (idx !== -1) player.drawnCards.splice(idx, 1);
                        this.addLog(`${player.name} 使用护盾抵消了重复数字 ${card.value}！`);
                    } else {
                        player.isEliminated = true;
                        player.roundScore = 0;
                        result.eliminated = true;
                        this.addLog(`${player.name} 抽到重复数字 ${card.value}，本轮被淘汰！`, 'important');
                    }
                } else {
                    player.drawnNumbers.push(card.value);
                    player.roundScore += card.value;
                    result.roundScore = player.roundScore;
                    player.consecutiveNumbers++;
                    
                    if (player.consecutiveNumbers >= SEVEN_STREAK_COUNT) {
                        player.roundScore += SEVEN_STREAK_BONUS;
                        result.roundScore = player.roundScore;
                        result.sevenStreak = true;
                        player.isStand = true;
                        this.addLog(`${player.name} 完成7连翻，获得 +${SEVEN_STREAK_BONUS} 分！强制停牌。`);
                    }
                }
                break;
                
            case CARD_TYPES.BONUS:
                player.bonusCards.push(card.value);
                player.consecutiveNumbers = 0; // 非数字牌中断连翻
                if (card.value === 'x2') {
                    // x2 加分卡：立即将当前分数乘以二
                    player.roundScore *= 2;
                    result.roundScore = player.roundScore;
                    this.addLog(`${player.name} 获得×2，当前分数翻倍！`);
                } else {
                    // 其他加分卡：立即加入分数
                    player.roundScore += card.value;
                    result.roundScore = player.roundScore;
                    this.addLog(`${player.name} 获得加分卡: +${card.value}`);
                }
                break;
                
            case CARD_TYPES.FREEZE:
                result.freezeCard = true;
                player.consecutiveNumbers = 0; // 非数字牌中断连翻
                break;
                
            case CARD_TYPES.DRAW3:
                result.draw3Card = true;
                player.consecutiveNumbers = 0; // 非数字牌中断连翻
                break;
                
            case CARD_TYPES.SHIELD:
                player.consecutiveNumbers = 0; // 非数字牌中断连翻
                if (player.hasShield) {
                    result.shieldTransfer = true;
                } else {
                    player.hasShield = true;
                    this.addLog(`${player.name} 获得护身盾牌！`);
                }
                break;
        }
        
        // 推进到下一个位置并找还没行动的活跃玩家
        // 但如果抽到功能牌（冻住、连翻三张、有护盾时抽到盾），需要先使用后再推进
        const needAction = result.freezeCard || result.draw3Card || result.shieldTransfer;
        let foundNext = false;
        if (!needAction) {
            for (let i = 0; i < this.playerOrder.length; i++) {
                const idx = (this.currentSubTurnIndex + 1 + i) % this.playerOrder.length;
                const p = this.players.get(this.playerOrder[idx]);
                if (p && !p.isStand && !p.isEliminated && !p.isFreezed) {
                    result.nextPlayerId = p.id;
                    this.currentSubTurnIndex = idx;
                    foundNext = true;
                    break;
                }
            }
        } else {
            // 需要先使用功能牌，当前玩家保留轮次
            foundNext = true;
            result.nextPlayerId = playerId;
        }
        
        // 如果找不到下一个玩家，说明这个小回合结束了
        if (!foundNext || this.isRoundEnd()) {
            result.subRoundEnd = true;
            this.subRound++;
            this.currentSubTurnIndex = 0;
            
            // 找下一个小回合的第一个活跃玩家
            const active = this.getActivePlayers().filter(p => !p.isStand && !p.isEliminated && !p.isFreezed);
            if (active.length > 0) {
                result.nextPlayerId = active[0].id;
                this.currentSubTurnIndex = this.playerOrder.indexOf(active[0].id);
            }
            
            // 检查大回合是否结束
            if (this.isRoundEnd()) {
                result.roundEnd = true;
            }
            
            result.subRound = this.subRound;
        }
        
        return result;
    }
    
    // 推进副轮次（功能牌使用后调用）
    advanceSubTurn() {
        for (let i = 0; i < this.playerOrder.length; i++) {
            const idx = (this.currentSubTurnIndex + 1 + i) % this.playerOrder.length;
            const p = this.players.get(this.playerOrder[idx]);
            if (p && !p.isStand && !p.isEliminated && !p.isFreezed) {
                this.currentSubTurnIndex = idx;
                return;
            }
        }
        // 找不到下一个玩家，说明小回合结束
        this.subRound++;
        this.currentSubTurnIndex = 0;
        const active = this.getActivePlayers().filter(p => !p.isStand && !p.isEliminated && !p.isFreezed);
        if (active.length > 0) {
            this.currentSubTurnIndex = this.playerOrder.indexOf(active[0].id);
        }
    }
    
    advanceTurn() {
        this.currentTurnIndex++;
        if (this.currentTurnIndex >= this.playerOrder.length) {
            this.currentTurnIndex = 0;
        }
        
        // 跳过已完成的玩家
        const maxAttempts = this.playerOrder.length;
        for (let i = 0; i < maxAttempts; i++) {
            const player = this.getCurrentPlayer();
            if (player && !player.isStand && !player.isEliminated && !player.isFreezed) {
                break;
            }
            this.currentTurnIndex++;
            if (this.currentTurnIndex >= this.playerOrder.length) {
                this.currentTurnIndex = 0;
            }
        }
    }
    
    // 停牌 - 跳过该玩家，后续小回合不再参与
    stand(playerId) {
        const current = this.getCurrentSubTurnPlayer();
        if (!current || current.player.id !== playerId) {
            return { error: '不是你的回合' };
        }
        
        const player = current.player;
        if (player.isStand || player.isEliminated) {
            return { error: '无法停牌' };
        }
        
        player.isStand = true;
        this.addLog(`${player.name} 停牌，本轮得分: ${player.roundScore}`);
        
        const result = {
            playerId,
            playerName: player.name,
            roundScore: player.roundScore,
            nextPlayerId: null,
            subRoundEnd: false,
            roundEnd: false,
            subRound: this.subRound
        };
        
        // 找下一个活跃玩家
        let foundNext = false;
        for (let i = 0; i < this.playerOrder.length; i++) {
            const idx = (this.currentSubTurnIndex + 1 + i) % this.playerOrder.length;
            const p = this.players.get(this.playerOrder[idx]);
            if (p && !p.isStand && !p.isEliminated && !p.isFreezed) {
                result.nextPlayerId = p.id;
                this.currentSubTurnIndex = idx;
                foundNext = true;
                break;
            }
        }
        
        if (!foundNext) {
            result.subRoundEnd = true;
            this.subRound++;
            
            const active = this.getActivePlayers().filter(p => !p.isStand && !p.isEliminated && !p.isFreezed);
            if (active.length > 0) {
                result.nextPlayerId = active[0].id;
                this.currentSubTurnIndex = this.playerOrder.indexOf(active[0].id);
            }
            
            if (this.isRoundEnd()) {
                result.roundEnd = true;
            }
            
            result.subRound = this.subRound;
        }
        
        return result;
    }
    
    // 使用冻住功能卡
    useFreeze(playerId, targetId) {
        const player = this.players.get(playerId);
        const target = this.players.get(targetId);
        if (!target) return { error: '目标玩家不存在' };
        
        const activePlayers = this.getActivePlayers().filter(p => !p.isStand && !p.isEliminated && p.id !== playerId);
        if (activePlayers.length === 0) {
            // 场上只有自己一个人，冻住自己后本回合结束
            player.isEliminated = true;
            this.addLog(`${player.name} 冻住自己，本轮被淘汰！`);
            return {
                selfEliminated: true,
                playerId,
                nextPlayerId: null,
                roundEnd: true  // 直接结束回合
            };
        }
        
        target.isFreezed = true;
        target.isStand = true;
        this.addLog(`${player.name} 冻住了 ${target.name}！`);
        
        return {
            playerId,
            playerName: player.name,
            targetId,
            targetName: target.name,
            nextPlayerId: null,
            roundEnd: this.isRoundEnd()
        };
    }
    
    // 从牌堆抽一张牌（带弃牌堆回收逻辑）
    drawOneCard() {
        let card = this.deck.pop();
        if (!card) {
            // 牌堆空了，先用弃牌堆
            if (this.discardPile.length > 0) {
                this.deck = shuffleDeck(this.discardPile);
                this.addLog(`牌堆已空，回收弃牌堆 ${this.discardPile.length} 张牌重新洗牌！`);
                this.discardPile = [];
                io.to(this.code).emit('deck-reshuffled', { deckCount: this.deck.length });
                card = this.deck.pop();
            }
            // 弃牌堆也空了，回收当前玩家手中的牌
            if (!card) {
                const discardedCards = this.collectAllDiscardedCards();
                if (discardedCards.length > 0) {
                    this.deck = shuffleDeck(discardedCards);
                    this.addLog(`牌堆已空，回收当前 ${discardedCards.length} 张牌重新洗牌！`);
                    io.to(this.code).emit('deck-reshuffled', { deckCount: this.deck.length });
                    card = this.deck.pop();
                }
            }
        }
        return card;
    }

    // 使用连翻三张
    useDraw3(playerId, targetId) {
        const player = this.players.get(playerId);
        const target = this.players.get(targetId);
        if (!target) return { error: '目标玩家不存在' };
        
        this.addLog(`${player.name} 让 ${target.name} 连翻3张！`);
        
        const draws = [];
        for (let i = 0; i < 3; i++) {
            const card = this.drawOneCard();
            if (!card) break;
            
            target.drawnCards.push(card);
            draws.push(card);
            
            if (card.type === CARD_TYPES.NUMBER) {
                if (target.drawnNumbers.includes(card.value)) {
                    if (target.hasShield) {
                        target.hasShield = false;
                        const idx = target.drawnCards.findIndex(
                            c => c.type === CARD_TYPES.NUMBER && c.value === card.value
                        );
                        if (idx !== -1) target.drawnCards.splice(idx, 1);
                        this.addLog(`${target.name} 使用护盾抵消了重复数字！`);
                    } else {
                        target.isEliminated = true;
                        target.roundScore = 0;
                        this.addLog(`${target.name} 连翻时抽到重复数字，被淘汰！`);
                    }
                    break;
                } else {
                    target.drawnNumbers.push(card.value);
                    target.roundScore += card.value;
                    target.consecutiveNumbers++;
                }
            } else if (card.type === CARD_TYPES.BONUS) {
                // 加分卡立即生效
                target.consecutiveNumbers = 0;
                target.bonusCards.push(card.value);
                if (card.value === 'x2') {
                    target.roundScore *= 2;
                    this.addLog(`${target.name} 连翻获得×2，分数翻倍！`);
                } else {
                    target.roundScore += card.value;
                    this.addLog(`${target.name} 连翻获得加分卡: +${card.value}`);
                }
            } else if (card.type === CARD_TYPES.SHIELD) {
                target.consecutiveNumbers = 0;
                if (target.hasShield) {
                    // 已有护盾，触发转移标记（前端会弹出选择目标）
                    this.addLog(`${target.name} 连翻时再次抽到护盾，需转移！`);
                } else {
                    target.hasShield = true;
                    this.addLog(`${target.name} 连翻获得护身盾牌！`);
                }
            } else if (card.type === CARD_TYPES.FREEZE) {
                target.consecutiveNumbers = 0;
                this.addLog(`${target.name} 连翻抽到冻住卡！`);
            } else if (card.type === CARD_TYPES.DRAW3) {
                target.consecutiveNumbers = 0;
                this.addLog(`${target.name} 连翻抽到连翻三张卡！`);
            } else {
                // 未知类型，中断连翻
                target.consecutiveNumbers = 0;
            }
        }
        
        // 检查七连翻
        if (!target.isEliminated && target.consecutiveNumbers >= SEVEN_STREAK_COUNT) {
            target.roundScore += SEVEN_STREAK_BONUS;
            target.isStand = true;
            this.addLog(`${target.name} 连翻中完成7连翻！额外+${SEVEN_STREAK_BONUS}分，强制停牌！`);
        }
        
        return {
            playerId,
            playerName: player.name,
            targetId,
            targetName: target.name,
            draws,
            targetRoundScore: target.roundScore,
            targetEliminated: target.isEliminated,
            targetSevStreak: !target.isEliminated && target.consecutiveNumbers >= SEVEN_STREAK_COUNT
        };
    }
    
    // 转交护盾
    transferShield(playerId, targetId) {
        const player = this.players.get(playerId);
        const target = this.players.get(targetId);
        if (!target) return { error: '目标玩家不存在' };
        
        target.hasShield = true;
        this.addLog(`${player.name} 将护盾转交给了 ${target.name}！`);
        
        return { playerId, targetId, targetName: target.name };
    }
    
    // 回合结束，结算
    settleRound() {
        this.state = 'roundEnd';
        
        const results = [];
        this.getActivePlayers().forEach(player => {
            if (player.isEliminated) {
                results.push({
                    id: player.id,
                    name: player.name,
                    score: player.score,
                    roundScore: 0,
                    finalRoundScore: 0,
                    eliminated: true
                });
            } else {
                // roundScore 已经包含了加分卡的分数（获得时已加入）
                // x2 也已立即应用，所以 finalScore 就是 roundScore
                const finalScore = player.roundScore;
                
                player.score += finalScore;
                results.push({
                    id: player.id,
                    name: player.name,
                    score: player.score,
                    roundScore: player.roundScore,
                    finalRoundScore: finalScore,
                    bonusCards: [...player.bonusCards]  // 显示获得的加分卡
                });
                
                player.bonusCards = [];
                
                if (player.score >= WINNING_SCORE && !this.winner) {
                    this.winner = player;
                }
            }
        });
        
        this.addLog(`第 ${this.round} 回合结束！`);
        return results;
    }
    
    isGameEnd() {
        return this.winner !== null;
    }
    
    addLog(message, type = 'normal') {
        const entry = { message, type, timestamp: Date.now() };
        this.gameLog.push(entry);
        if (this.gameLog.length > 100) {
            this.gameLog.shift();
        }
    }
    
    // 回收所有已抽的牌（包括所有玩家，含已被淘汰的）
    collectAllDiscardedCards() {
        const collected = [];
        this.getPlayersArray().forEach(player => {
            collected.push(...player.drawnCards);
            player.drawnCards = [];
        });
        return collected;
    }
}

// 存储所有房间
const rooms = new Map();

io.on('connection', (socket) => {
    console.log('用户连接:', socket.id);
    let currentRoom = null;
    let currentPlayer = null;
    
    socket.on('join-room', ({ playerName, roomCode }) => {
        try {
            let room;
            
            if (roomCode) {
                room = rooms.get(roomCode.toUpperCase());
                if (!room) {
                    socket.emit('error', { message: '房间不存在' });
                    return;
                }
                if (room.state !== 'waiting') {
                    socket.emit('error', { message: '游戏已经开始' });
                    return;
                }
                if (room.players.size >= 8) {
                    socket.emit('error', { message: '房间已满' });
                    return;
                }
            } else {
                roomCode = generateRoomCode();
                room = new GameRoom(roomCode);
                rooms.set(roomCode, room);
            }
            
            currentPlayer = room.addPlayer(socket.id, playerName);
            currentRoom = room;
            socket.join(roomCode);
            
            socket.emit('join-success', {
                roomCode,
                player: currentPlayer,
                players: room.getActivePlayers(),
                playerOrder: room.playerOrder
            });
            
            socket.to(roomCode).emit('player-joined', {
                player: currentPlayer,
                players: room.getActivePlayers(),
                playerOrder: room.playerOrder
            });
            
            room.addLog(`${playerName} 加入了房间`);
        } catch (error) {
            console.error('加入房间错误:', error);
            socket.emit('error', { message: '加入房间失败' });
        }
    });
    
    socket.on('toggle-ready', () => {
        if (!currentRoom) return;
        
        currentPlayer.ready = !currentPlayer.ready;
        io.to(currentRoom.code).emit('player-ready', {
            playerId: socket.id,
            ready: currentPlayer.ready,
            players: currentRoom.getActivePlayers()
        });
        
        currentRoom.addLog(`${currentPlayer.name} ${currentPlayer.ready ? '准备' : '取消准备'}`);
        
        if (currentRoom.allPlayersReady()) {
            setTimeout(() => startGame(), 1000);
        }
    });
    
    function startGame() {
        if (!currentRoom) return;
        
        currentRoom.state = 'playing';
        const startData = currentRoom.startNewRound();
        
        io.to(currentRoom.code).emit('game-start', {
            round: currentRoom.round,
            players: currentRoom.getActivePlayers(),
            playerOrder: currentRoom.playerOrder,
            currentPlayerId: startData.currentPlayerId,
            deckCount: startData.deckCount
        });
    }
    
    socket.on('draw-card', () => {
        if (!currentRoom || currentRoom.state !== 'playing') return;
        
        const result = currentRoom.drawCard(socket.id);
        
        if (result.error) {
            socket.emit('notification', { message: result.error });
            return;
        }
        
        io.to(currentRoom.code).emit('card-drawn', result);
        broadcastTurnState();
        
        if (result.freezeCard || result.draw3Card || result.shieldTransfer) {
            socket.emit('choose-target', {
                type: result.freezeCard ? 'freeze' : (result.draw3Card ? 'draw3' : 'shield'),
                card: currentRoom.players.get(socket.id).drawnCards[
                    currentRoom.players.get(socket.id).drawnCards.length - 1
                ]
            });
        }
        
        if (result.roundEnd) {
            setTimeout(() => endRound(), 1500);
        }
    });
    
    socket.on('use-function-card', ({ targetId, card }) => {
        if (!currentRoom || currentRoom.state !== 'playing') return;
        
        let result;
        switch (card.type) {
            case CARD_TYPES.FREEZE:
                result = currentRoom.useFreeze(socket.id, targetId);
                io.to(currentRoom.code).emit('function-card-used', { type: 'freeze', ...result });
                break;
                
            case CARD_TYPES.DRAW3:
                result = currentRoom.useDraw3(socket.id, targetId);
                io.to(currentRoom.code).emit('function-card-used', { type: 'draw3', ...result });
                break;
                
            case CARD_TYPES.SHIELD:
                result = currentRoom.transferShield(socket.id, targetId);
                io.to(currentRoom.code).emit('shield-transferred', result);
                break;
        }
        
        // 如果有错误（如目标不存在），不推进轮次
        if (result?.error) {
            socket.emit('notification', { message: result.error });
            return;
        }
        
        // 功能牌使用后推进轮次到下一个玩家
        if (result && !result.roundEnd && !result.selfEliminated) {
            currentRoom.advanceSubTurn();
        }
        
        broadcastTurnState();
        
        // 功能牌结果直接标记回合结束，或推进轮次后回合结束了，都要触发 endRound
        if (result?.roundEnd || currentRoom.isRoundEnd()) {
            setTimeout(() => endRound(), 1500);
        }
    });
    
    socket.on('stand', () => {
        if (!currentRoom || currentRoom.state !== 'playing') return;
        
        const result = currentRoom.stand(socket.id);
        
        if (result.error) {
            socket.emit('notification', { message: result.error });
            return;
        }
        
        io.to(currentRoom.code).emit('player-stood', result);
        broadcastTurnState();
        
        if (result.roundEnd) {
            setTimeout(() => endRound(), 1500);
        }
    });
    
    function broadcastTurnState() {
        const currentSubTurnPlayer = currentRoom.getCurrentSubTurnPlayer();
        io.to(currentRoom.code).emit('turn-update', {
            currentPlayerId: currentSubTurnPlayer?.player?.id || null,
            players: currentRoom.getActivePlayers().map(p => ({
                id: p.id,
                name: p.name,
                score: p.score,
                roundScore: p.roundScore,
                isStand: p.isStand,
                isEliminated: p.isEliminated,
                isFreezed: p.isFreezed,
                hasShield: p.hasShield,
                bonusCards: p.bonusCards,
                drawnCards: p.drawnCards
            }))
        });
    }
    
    function endRound() {
        const results = currentRoom.settleRound();
        
        io.to(currentRoom.code).emit('round-end', {
            round: currentRoom.round,
            results
        });
        
        if (currentRoom.isGameEnd()) {
            setTimeout(() => endGame(), 2000);
        } else {
            setTimeout(() => {
                const startData = currentRoom.startNewRound();
                io.to(currentRoom.code).emit('new-round', {
                    round: currentRoom.round,
                    players: currentRoom.getActivePlayers(),
                    playerOrder: currentRoom.playerOrder,
                    currentPlayerId: startData.currentPlayerId,
                    deckCount: startData.deckCount
                });
            }, 3000);
        }
    }
    
    function endGame() {
        currentRoom.state = 'gameEnd';
        
        const sortedPlayers = [...currentRoom.getActivePlayers()].sort((a, b) => b.score - a.score);
        
        io.to(currentRoom.code).emit('game-end', {
            winner: currentRoom.winner,
            players: sortedPlayers.map((p, i) => ({ ...p, rank: i + 1 })),
            gameLog: currentRoom.gameLog
        });
    }
    
    socket.on('restart-game', () => {
        if (!currentRoom) return;
        
        currentRoom.round = 0;
        currentRoom.winner = null;
        currentRoom.state = 'waiting';
        currentRoom.currentTurnIndex = 0;
        currentRoom.currentSubTurnIndex = 0;
        currentRoom.deck = [];  // 重置牌堆
        currentRoom.discardPile = [];  // 重置弃牌堆
        
        currentRoom.getActivePlayers().forEach(p => {
            p.score = 0;
            p.ready = false;
            p.bonusCards = [];
            p.hasShield = false;
            p.roundScore = 0;
            p.drawnCards = [];
            p.drawnNumbers = [];
            p.consecutiveNumbers = 0;
            p.isStand = false;
            p.isEliminated = false;
            p.isFreezed = false;
        });
        
        currentRoom.gameLog = [];
        currentRoom.addLog('游戏重新开始，等待玩家准备...');
        
        io.to(currentRoom.code).emit('game-restart', {
            players: currentRoom.getActivePlayers(),
            playerOrder: currentRoom.playerOrder
        });
    });
    
    socket.on('leave-room', () => {
        if (!currentRoom) return;
        
        const playerName = currentPlayer.name;
        currentRoom.removePlayer(socket.id);
        socket.leave(currentRoom.code);
        
        io.to(currentRoom.code).emit('player-left', {
            playerId: socket.id,
            players: currentRoom.getActivePlayers(),
            playerOrder: currentRoom.playerOrder
        });
        
        currentRoom.addLog(`${playerName} 离开了房间`);
        
        if (currentRoom.players.size === 0) {
            rooms.delete(currentRoom.code);
        }
        
        currentRoom = null;
        currentPlayer = null;
    });
    
    socket.on('disconnect', () => {
        console.log('用户断开:', socket.id);
        if (currentRoom) {
            const playerName = currentPlayer?.name || '未知玩家';
            currentRoom.removePlayer(socket.id);
            
            io.to(currentRoom.code).emit('player-left', {
                playerId: socket.id,
                players: currentRoom.getActivePlayers(),
                playerOrder: currentRoom.playerOrder
            });
            
            currentRoom.addLog(`${playerName} 断开连接`);
            
            if (currentRoom.players.size === 0) {
                rooms.delete(currentRoom.code);
            }
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`惊魂七游戏服务器运行在 http://localhost:${PORT}`);
});
