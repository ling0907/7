// 惊魂七 - 客户端游戏逻辑
const socket = io();

// 游戏状态
const gameState = {
    playerId: null,
    playerName: null,
    roomCode: null,
    players: [],
    playerOrder: [],
    currentPlayerId: null,
    currentRound: 0,
    currentSubRound: 1,
    deckCount: 0,
    pendingCard: null
};

// DOM 元素
const screens = {
    login: document.getElementById('login-screen'),
    rules: document.getElementById('rules-screen'),
    lobby: document.getElementById('lobby-screen'),
    game: document.getElementById('game-screen'),
    end: document.getElementById('end-screen')
};

function showScreen(screenName) {
    // 记录切换前的屏幕（用于从规则页返回）
    if (screenName !== 'rules') {
        screens[screenName]?._prevScreen = screenName;
    }
    Object.values(screens).forEach(screen => screen.classList.add('hidden'));
    screens[screenName]?.classList.remove('hidden');
}

document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('join-btn').addEventListener('click', joinRoom);
    document.getElementById('player-name').addEventListener('keypress', (e) => { if (e.key === 'Enter') joinRoom(); });
    document.getElementById('room-code').addEventListener('keypress', (e) => { if (e.key === 'Enter') joinRoom(); });
    document.getElementById('show-rules').addEventListener('click', () => { screens.rules._prevScreen = 'login'; showScreen('rules'); });
    document.getElementById('rules-btn-lobby').addEventListener('click', () => { screens.rules._prevScreen = 'lobby'; showScreen('rules'); });
    document.getElementById('rules-btn-game').addEventListener('click', () => { screens.rules._prevScreen = 'game'; showScreen('rules'); });
    document.getElementById('close-rules').addEventListener('click', () => showScreen(screens.rules._prevScreen || 'login'));
    document.getElementById('ready-btn').addEventListener('click', toggleReady);
    document.getElementById('leave-room').addEventListener('click', leaveRoom);
    document.getElementById('copy-room').addEventListener('click', copyRoomCode);
    document.getElementById('draw-btn').addEventListener('click', drawCard);
    document.getElementById('stand-btn').addEventListener('click', stand);
    document.getElementById('modal-cancel').addEventListener('click', closeModal);
    document.getElementById('play-again').addEventListener('click', playAgain);
    document.getElementById('back-to-lobby').addEventListener('click', backToLobby);
});

function joinRoom() {
    const playerName = document.getElementById('player-name').value.trim();
    const roomCode = document.getElementById('room-code').value.trim().toUpperCase();
    if (!playerName) { showError('请输入昵称'); return; }
    socket.emit('join-room', { playerName, roomCode });
}

socket.on('join-success', (data) => {
    gameState.playerId = socket.id;
    gameState.playerName = data.player.name;
    gameState.roomCode = data.roomCode;
    gameState.players = data.players;
    gameState.playerOrder = data.playerOrder;
    updateLobbyPlayers();
    document.getElementById('room-code-display').textContent = data.roomCode;
    showScreen('lobby');
    clearError();
});

socket.on('error', (data) => showError(data.message));

socket.on('player-joined', (data) => {
    gameState.players = data.players;
    gameState.playerOrder = data.playerOrder;
    if (!screens.lobby.classList.contains('hidden')) updateLobbyPlayers();
    addLog(`${data.player.name} 加入了房间`);
});

socket.on('player-left', (data) => {
    gameState.players = data.players;
    gameState.playerOrder = data.playerOrder;
    if (!screens.lobby.classList.contains('hidden')) updateLobbyPlayers();
    addLog(`玩家离开了房间`);
});

socket.on('player-ready', (data) => {
    gameState.players = data.players;
    updateLobbyPlayers();
    if (data.players.every(p => p.ready)) setStatus('所有玩家已准备，游戏即将开始...');
});

socket.on('game-start', (data) => {
    gameState.currentRound = data.round;
    gameState.currentSubRound = data.subRound || 1;
    gameState.deckCount = data.deckCount;
    gameState.players = data.players;
    gameState.playerOrder = data.playerOrder;
    gameState.currentPlayerId = data.currentPlayerId;
    showScreen('game');
    initGameUI();
    showNotification(`第 ${data.round} 回合开始！`);
});

socket.on('turn-update', (data) => {
    gameState.currentPlayerId = data.currentPlayerId;
    gameState.players = data.players;
    updateAllPlayersDisplay();
    updateTurnIndicator();
    updateMyStatus();
});

socket.on('deck-reshuffled', (data) => {
    gameState.deckCount = data.deckCount;
    updateDeckCount();
    showNotification(`🔄 牌堆已空，回收卡牌重新洗牌！剩余 ${data.deckCount} 张`);
});

socket.on('card-drawn', (data) => {
    gameState.deckCount = data.deckCount;
    gameState.currentPlayerId = data.nextPlayerId;
    gameState.currentSubRound = data.subRound;
    updateDeckCount();
    animateCard(data);
    
    if (data.sevenStreak) showNotification(`🎉 ${data.playerName} 7连翻！额外+15分！强制停牌！`);
    if (data.eliminated) showNotification(`💀 ${data.playerName} 抽到重复数字！被淘汰！`);
    if (data.shielded) showNotification(`🛡️ ${data.playerName} 使用护盾抵消了淘汰！`);
    if (data.subRoundEnd) showNotification(`📍 进入第 ${data.subRound} 轮`);
    
    updateAllPlayersDisplay();
    updateTurnIndicator();
    updateMyStatus();
    
    if (data.roundEnd) {
        showNotification('所有玩家已淘汰，本回合结束！');
    }
});

socket.on('player-stood', (data) => {
    addLog(`${data.playerName} 停牌，本轮得分: ${data.roundScore}`);
    gameState.currentPlayerId = data.nextPlayerId;
    gameState.currentSubRound = data.subRound;
    if (data.subRoundEnd) showNotification(`📍 进入第 ${data.subRound} 轮`);
    updateAllPlayersDisplay();
    updateTurnIndicator();
    updateMyStatus();
});

socket.on('function-card-used', (data) => {
    if (data.type === 'freeze') {
        addLog(`${data.playerName} 冻住了 ${data.targetName}！`);
        showNotification(data.selfEliminated ? `💀 ${data.playerName} 冻住自己被淘汰！` : `❄️ ${data.targetName} 被冻住了！`);
    } else if (data.type === 'draw3') {
        addLog(`${data.playerName} 让 ${data.targetName} 连翻3张！`);
        showNotification(`🎴 ${data.targetName} 被迫连翻3张！`);
        if (data.targetSevStreak) showNotification(`🎉 ${data.targetName} 连翻中完成7连翻！额外+15分！强制停牌！`);
        if (data.targetEliminated) showNotification(`💀 ${data.targetName} 连翻中抽到重复数字被淘汰！`);
    }
    updateAllPlayersDisplay();
});

socket.on('shield-transferred', (data) => {
    addLog(`${data.playerName} 将护盾转交给了 ${data.targetName}！`);
    showNotification(`🛡️ ${data.targetName} 获得了护盾！`);
});

socket.on('choose-target', (data) => {
    gameState.pendingCard = data;
    showTargetModal(data);
});

socket.on('round-end', (data) => {
    showNotification(`第 ${data.round} 回合结束！`);
    showRoundSummary(data.results);
    data.results.forEach(result => {
        const player = gameState.players.find(p => p.id === result.id);
        if (player) player.score = result.score;
    });
    updateAllPlayersDisplay();
});

socket.on('new-round', (data) => {
    gameState.currentRound = data.round;
    gameState.currentSubRound = data.subRound || 1;
    gameState.deckCount = data.deckCount;
    gameState.players = data.players;
    gameState.playerOrder = data.playerOrder;
    gameState.currentPlayerId = data.currentPlayerId;
    initGameUI();
    showNotification(`第 ${data.round} 回合开始！`);
});

socket.on('game-end', (data) => {
    showScreen('end');
    const winnerDisplay = document.getElementById('winner-display');
    document.getElementById('end-title').textContent = `🏆 游戏结束！`;
    
    if (data.winner) {
        winnerDisplay.innerHTML = `<div class="crown">👑</div><p>获胜者：<strong>${data.winner.name}</strong></p><p>得分：<strong>${data.winner.score}</strong></p>`;
        winnerDisplay.style.color = data.winner.id === gameState.playerId ? '#fbbf24' : '#f8fafc';
    }
    
    document.getElementById('final-scores').innerHTML = data.players.map(p => 
        `<div class="score-row ${p.rank === 1 ? 'winner' : ''}"><span>#${p.rank} ${p.name}</span><span>${p.score} 分</span></div>`
    ).join('');
});

socket.on('game-restart', (data) => {
    gameState.players = data.players;
    gameState.playerOrder = data.playerOrder;
    gameState.currentRound = 0;
    updateLobbyPlayers();
    showScreen('lobby');
    setStatus('游戏重新开始，等待玩家准备...');
});

// 辅助函数
function showError(msg) { document.getElementById('error-msg').textContent = msg; }
function clearError() { document.getElementById('error-msg').textContent = ''; }
function setStatus(msg) { document.getElementById('lobby-status').textContent = msg; }

function showNotification(msg) {
    const notification = document.getElementById('notification');
    document.getElementById('notification-text').textContent = msg;
    notification.classList.remove('hidden');
    setTimeout(() => notification.classList.add('hidden'), 3000);
}

function addLog(msg, type = 'normal') {
    const logEntries = document.getElementById('log-entries');
    const entry = document.createElement('div');
    entry.className = `log-entry ${type}`;
    entry.textContent = msg;
    logEntries.insertBefore(entry, logEntries.firstChild);
    while (logEntries.children.length > 20) logEntries.removeChild(logEntries.lastChild);
}

function toggleReady() { socket.emit('toggle-ready'); }

function updateReadyButton() {
    const btn = document.getElementById('ready-btn');
    const p = gameState.players.find(p => p.id === gameState.playerId);
    if (p?.ready) {
        btn.textContent = '取消准备';
        btn.classList.remove('primary');
        btn.classList.add('secondary');
    } else {
        btn.textContent = '准备';
        btn.classList.remove('secondary');
        btn.classList.add('primary');
    }
}

function updateLobbyPlayers() {
    const list = document.getElementById('players-in-room');
    list.innerHTML = gameState.players.map((p, idx) => 
        `<li><span>${p.name} ${p.id === gameState.playerId ? '(你)' : ''} ${getTurnOrder(idx)}</span><span class="${p.ready ? 'ready-status' : 'not-ready'}">${p.ready ? '✓ 已准备' : '等待中...'}</span></li>`
    ).join('');
    updateReadyButton();
}

function getTurnOrder(idx) { return ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧'][idx] || ''; }
function leaveRoom() { socket.emit('leave-room'); showScreen('login'); }
function copyRoomCode() { navigator.clipboard.writeText(gameState.roomCode); showNotification('房间号已复制！'); }

function initGameUI() {
    document.getElementById('round-number').textContent = gameState.currentRound;
    document.getElementById('sub-round-number').textContent = gameState.currentSubRound;
    document.getElementById('deck-count').textContent = gameState.deckCount;
    document.getElementById('log-entries').innerHTML = '';
    updateAllPlayersDisplay();
    updateTurnIndicator();
    updateMyStatus();
    clearMyDrawnCards();
}

function updateDeckCount() { document.getElementById('deck-count').textContent = gameState.deckCount; }

function updateTurnIndicator() {
    const currentPlayer = gameState.players.find(p => p.id === gameState.currentPlayerId);
    const isMyTurn = gameState.currentPlayerId === gameState.playerId;
    const myPlayer = gameState.players.find(p => p.id === gameState.playerId);
    
    const indicator = document.getElementById('turn-indicator');
    if (indicator) {
        indicator.innerHTML = `<div class="current-turn ${isMyTurn ? 'my-turn' : ''}"><span class="turn-player">轮到: ${currentPlayer?.name || '-'}</span>${isMyTurn ? '<span class="turn-badge">你的回合！</span>' : ''}</div>`;
    }
    
    // 更新按钮状态 - 只有轮到自己才能操作
    if (isMyTurn && myPlayer && !myPlayer.isStand && !myPlayer.isEliminated) {
        enableActions();
    } else {
        disableActions();
    }
}

function updateAllPlayersDisplay() {
    const container = document.getElementById('players-grid');
    if (!container) return;
    
    container.innerHTML = gameState.players.map((p, idx) => {
        const isCurrent = p.id === gameState.currentPlayerId;
        let statusIcon = '', statusText = '';
        
        if (p.isEliminated) { statusIcon = '💀'; statusText = '淘汰'; }
        else if (p.isStand) { statusIcon = '✓'; statusText = '已停牌'; }
        else if (p.isFreezed) { statusIcon = '❄️'; statusText = '被冻住'; }
        else if (isCurrent) { statusIcon = '🎴'; statusText = '回合中'; }
        else { statusIcon = '⏳'; statusText = '等待中'; }
        
        return `
            <div class="player-card ${isCurrent ? 'current' : ''} ${p.id === gameState.playerId ? 'self' : ''}">
                <div class="player-header">
                    <span class="player-name">${statusIcon} ${p.name} ${getTurnOrder(idx)}</span>
                    ${p.hasShield ? '<span class="shield-badge" title="有护盾">🛡️</span>' : ''}
                </div>
                <div class="player-scores">
                    <span>总分: <strong>${p.score}</strong></span>
                    <span>本轮: <strong>${p.roundScore}</strong></span>
                </div>
                <div class="player-status-text">${statusText}</div>
                <div class="player-cards">${p.drawnCards?.map(c => `<span class="mini-card ${c.type}" title="${c.display}">${c.display}</span>`).join('') || ''}</div>
            </div>
        `;
    }).join('');
}

function updateMyStatus() {
    const myPlayer = gameState.players.find(p => p.id === gameState.playerId);
    if (!myPlayer) return;
    
    document.getElementById('my-total-score').textContent = myPlayer.score;
    document.getElementById('my-round-score').textContent = myPlayer.roundScore;
    
    // 更新加成卡
    document.getElementById('bonus-cards').innerHTML = myPlayer.bonusCards?.map(bonus => 
        `<span class="mini-card bonus">${formatBonus(bonus)}</span>`
    ).join('') || '';
    
    // 更新护盾状态
    const shieldIndicator = document.getElementById('has-shield');
    if (myPlayer.hasShield) {
        shieldIndicator.textContent = '🛡️ 有护盾';
        shieldIndicator.className = 'shield-indicator active';
    } else {
        shieldIndicator.textContent = '无护盾';
        shieldIndicator.className = 'shield-indicator inactive';
    }
    
    updateMyDrawnCards(myPlayer.drawnCards || []);
    
    // 更新状态文本
    const statusText = document.getElementById('player-status-text');
    const isMyTurn = gameState.currentPlayerId === gameState.playerId;
    
    if (myPlayer.isEliminated) { statusText.textContent = '💀 你已被淘汰'; statusText.className = 'status-text status-eliminated'; }
    else if (myPlayer.isStand) { statusText.textContent = '✓ 你已停牌'; statusText.className = 'status-text status-stand'; }
    else if (myPlayer.isFreezed) { statusText.textContent = '❄️ 你被冻住了'; statusText.className = 'status-text status-freezed'; }
    else if (isMyTurn) { statusText.textContent = '🎴 你的回合！选择抽牌或停牌'; statusText.className = 'status-text status-myturn'; }
    else { statusText.textContent = '⏳ 等待其他玩家...'; statusText.className = 'status-text status-waiting'; }
    
    // 更新按钮
    const canAct = isMyTurn && !myPlayer.isStand && !myPlayer.isEliminated;
    document.getElementById('draw-btn').disabled = !canAct;
    document.getElementById('stand-btn').disabled = !canAct;
}

function updateMyDrawnCards(cards) {
    document.getElementById('my-drawn-cards').innerHTML = cards.map(c => 
        `<div class="card ${c.type}">${c.display}</div>`
    ).join('');
}

function clearMyDrawnCards() { document.getElementById('my-drawn-cards').innerHTML = ''; }

function animateCard(data) {
    if (data.playerId === gameState.playerId) {
        const container = document.getElementById('my-drawn-cards');
        const cardEl = document.createElement('div');
        cardEl.className = `card ${data.card.type}`;
        cardEl.textContent = data.card.display;
        container.appendChild(cardEl);
    }
}

function drawCard() {
    if (gameState.currentPlayerId !== gameState.playerId) { showNotification('还没轮到你！'); return; }
    socket.emit('draw-card');
}

function stand() {
    if (gameState.currentPlayerId !== gameState.playerId) { showNotification('还没轮到你！'); return; }
    socket.emit('stand');
}

function enableActions() {
    document.getElementById('draw-btn').disabled = false;
    document.getElementById('stand-btn').disabled = false;
}

function disableActions() {
    document.getElementById('draw-btn').disabled = true;
    document.getElementById('stand-btn').disabled = true;
}

function showTargetModal(data) {
    const modal = document.getElementById('target-modal');
    const options = document.getElementById('modal-options');
    const title = document.getElementById('modal-title');
    
    const cardName = { 'freeze': '❄️ 冻住你了 - 选择要冻住的玩家', 'draw3': '🎴 连翻三张 - 选择连翻目标', 'shield': '🛡️ 护盾转移 - 选择转交对象' };
    title.textContent = cardName[data.type] || '选择目标';
    
    const availablePlayers = gameState.players.filter(p => {
        if (data.type === 'freeze') {
            // 冻住：有其他活跃玩家时排除自己，只剩自己时必须选自己
            const otherActive = gameState.players.filter(op => op.id !== gameState.playerId && !op.isStand && !op.isEliminated);
            if (p.id === gameState.playerId && otherActive.length > 0) return false;
            return !p.isStand && !p.isEliminated;
        }
        if (data.type === 'draw3') return !p.isStand && !p.isEliminated; // 三连翻可以对自己使用
        return p.id !== gameState.playerId;
    });
    
    options.innerHTML = availablePlayers.map(p => {
        let extra = '';
        if (p.hasShield) extra = '🛡️';
        if (p.isStand) extra = '✓';
        if (p.isEliminated) extra = '💀';
        return `<button class="option-btn" data-id="${p.id}">${p.name} ${p.id === gameState.playerId ? '(自己)' : ''} ${extra}</button>`;
    }).join('');
    
    options.querySelectorAll('.option-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            socket.emit('use-function-card', { targetId: btn.dataset.id, card: data.card });
            closeModal();
        });
    });
    
    modal.classList.remove('hidden');
}

function closeModal() {
    document.getElementById('target-modal').classList.add('hidden');
    gameState.pendingCard = null;
}

function showRoundSummary(results) {
    showNotification(`结算: ${results.map(r => r.eliminated ? `${r.name}: 淘汰` : `${r.name}: +${r.finalRoundScore || r.roundScore}`).join(' | ')}`);
}

function formatBonus(bonus) { return bonus === 'x2' ? '×2' : `+${bonus}`; }
function playAgain() { socket.emit('restart-game'); }
function backToLobby() { socket.emit('leave-room'); showScreen('login'); }
