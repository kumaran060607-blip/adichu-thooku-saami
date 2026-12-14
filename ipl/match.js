"use strict";

// ======================================================
// ADICHU THOOKU SAAMI
// MATCH ENGINE - OVER BY OVER SIMULATION
// Firebase + Player Ratings Based Gameplay
// ======================================================

const firebaseConfig = {
  apiKey: "AIzaSyANUlhUxXo3LEJCaHwTa7F8hRdbuUiVtdM",
  authDomain: "adichu-thooku-saami.firebaseapp.com",
  projectId: "adichu-thooku-saami",
  storageBucket: "adichu-thooku-saami.firebasestorage.app",
  messagingSenderId: "235604258156",
  appId: "1:235604258156:web:eeda3431ff6951ae801749",
  measurementId: "G-RHGSXHJ4BR"
};

if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);

const auth = firebase.auth();
const db = firebase.firestore();
const $ = id => document.getElementById(id);

const MAX_OVERS = 20;
const MAX_WICKETS = 10;
const MAX_BOWLER_OVERS = 4;
const XI_SIZE = 11;
const MAX_UNDO = 10;

let user = null;
let roomId = null;
let room = null;
let myTeam = null;
let players = [];
let unsubscribe = null;

let selectedXI = [];
let xiDraftTeamId = null;
let editingXI = false;
let busy = false;
let isHost = false;
let aiLineupUpdateRunning = false;

// ======================================================
// BASIC HELPERS
// ======================================================

function toast(message) {
  const el = $("toast");

  if (!el) {
    console.log(message);
    return;
  }

  el.textContent = message;
  el.classList.add("show");

  clearTimeout(toast.timer);

  toast.timer = setTimeout(() => {
    el.classList.remove("show");
  }, 3000);
}

function setText(id, value) {
  const el = $(id);
  if (el) el.textContent = value;
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function roomRef() {
  return db.collection("rooms").doc(roomId);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function getTeams() {
  return Array.isArray(room?.teams) ? room.teams : [];
}

function getTeam(id) {
  return getTeams().find(team => team.id === id) || null;
}

function getMyTeam() {
  return getTeams().find(team =>
    team.ownerId === user?.uid &&
    team.ownerType === "HUMAN"
  ) || null;
}

function isHostUser() {
  return room?.hostId === user?.uid;
}

function isAI(team) {
  return team?.ownerType === "AI";
}

function canControlTeam(teamId) {
  const team = getTeam(teamId);

  if (!team) return false;

  if (isAI(team)) return isHost;

  return team.ownerType === "HUMAN" &&
    team.ownerId === user?.uid;
}

function canOperateMatch(matchState = getCurrentMatch()) {
  if (!matchState || !user) return false;

  if (isHostUser()) return true;

  const current = matchState.current;

  return !!current && (
    canControlTeam(current.battingTeamId) ||
    canControlTeam(current.bowlingTeamId)
  );
}

function canOperateMatchData(data, matchState) {
  if (!user || !matchState?.current) return false;

  if (data?.hostId === user.uid) return true;

  const teams = Array.isArray(data?.teams) ? data.teams : [];

  return [
    matchState.current.battingTeamId,
    matchState.current.bowlingTeamId
  ].some(teamId => {
    const team = teams.find(item => item.id === teamId);

    return team?.ownerType === "HUMAN" &&
      team.ownerId === user.uid;
  });
}

function participatingTeams() {
  return getTeams().filter(team =>
    team.ownerType === "HUMAN" ||
    team.ownerType === "AI"
  );
}

function getSquad(team) {
  return Array.isArray(team?.squad) ? team.squad : [];
}

function playerById(id) {
  return players.find(player =>
    String(player.Player_ID) === String(id)
  ) || null;
}

function playerName(id) {
  return playerById(id)?.Player_Name || "Unknown Player";
}

function playerRating(id, field) {
  const player = playerById(id);
  const value = Number(player?.[field] || 0);

  return Math.max(1, Math.min(100, value || 50));
}

function getSquadPlayers(team) {
  return getSquad(team)
    .map(item => playerById(item.playerId))
    .filter(Boolean);
}

function getLineup(teamId) {
  return room?.matchState?.lineups?.[teamId] || [];
}

function getCurrentMatch() {
  return room?.matchState || null;
}

function currentInnings() {
  return getCurrentMatch()?.current || null;
}

function currentLineup(teamId) {
  return getLineup(teamId);
}

function formatOvers(balls) {
  balls = Number(balls || 0);
  return `${Math.floor(balls / 6)}.${balls % 6}`;
}

function runsPerOver(score, balls) {
  return balls
    ? (score / (balls / 6)).toFixed(2)
    : "0.00";
}

function getBattingStats(state, playerId) {
  return state.battingStats?.[playerId] || {
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    out: false,
    dismissal: "not out"
  };
}

function getBowlingStats(state, playerId) {
  return state.bowlingStats?.[playerId] || {
    balls: 0,
    runs: 0,
    wickets: 0,
    wides: 0,
    noBalls: 0
  };
}

function getBattingTeam(state) {
  return getTeam(state.battingTeamId);
}

function getBowlingTeam(state) {
  return getTeam(state.bowlingTeamId);
}

function teamsReadyForToss(teamA, teamB) {
  if (!teamA || !teamB) return false;

  const ready = getCurrentMatch()?.readyTeams || {};

  const isReady = team =>
    getLineup(team.id).length === XI_SIZE &&
    (isAI(team) || ready[team.id] === true);

  return isReady(teamA) && isReady(teamB);
}

// ======================================================
// CSV LOADING
// ======================================================

function parseCSV(text) {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];

    if (char === '"' && quoted && next === '"') {
      value += '"';
      i++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(value.trim());
      value = "";
    } else if (
      (char === "\n" || char === "\r") &&
      !quoted
    ) {
      if (char === "\r" && next === "\n") i++;

      row.push(value.trim());

      if (row.some(Boolean)) rows.push(row);

      row = [];
      value = "";
    } else {
      value += char;
    }
  }

  row.push(value.trim());

  if (row.some(Boolean)) rows.push(row);

  return rows;
}

async function loadPlayers() {
  const response = await fetch("./players.csv", {
    cache: "no-store"
  });

  if (!response.ok) {
    throw new Error("Unable to load players.csv.");
  }

  const csvText = (await response.text()).replace(/^\uFEFF/, "");
  const rows = parseCSV(csvText);

  if (rows.length < 2) {
    throw new Error("Player CSV is empty.");
  }

  const headers = rows[0].map(header => header.trim());

  const required = [
    "Player_ID",
    "Player_Name",
    "Country",
    "Role",
    "Overall_Rating",
    "Batting_Rating",
    "Bowling_Rating",
    "Fielding_Rating"
  ];

  const missing = required.filter(header => !headers.includes(header));

  if (missing.length) {
    throw new Error(
      "Missing players.csv columns: " + missing.join(", ")
    );
  }

  players = rows.slice(1).map(row => {
    const player = {};

    headers.forEach((header, index) => {
      player[header] = row[index] || "";
    });

    return player;
  }).filter(player =>
    player.Player_ID && player.Player_Name
  );
}

// ======================================================
// AUTHENTICATION + INITIALIZATION
// ======================================================

async function authenticate() {
  if (auth.currentUser) {
    user = auth.currentUser;
    return;
  }

  const result = await auth.signInAnonymously();
  user = result.user;
}

async function initialize() {
  try {
    const params = new URLSearchParams(location.search);

    roomId = params.get("roomId") || params.get("id");

    if (!roomId) {
      throw new Error("Room ID missing from URL.");
    }

    setText("connectionStatus", "Connecting...");

    await authenticate();
    await loadPlayers();

    unsubscribe = roomRef().onSnapshot(snapshot => {
      if (!snapshot.exists) {
        toast("Room not found.");
        return;
      }

      room = {
        id: snapshot.id,
        ...snapshot.data()
      };

      myTeam = getMyTeam();
      isHost = isHostUser();

      if (!myTeam) {
        setText("connectionStatus", "Team not found");
        toast("Your team is not assigned to this room.");
        return;
      }

      setText("connectionStatus", "Firebase connected");

      const dot = $("connectionDot");

      if (dot) {
        dot.style.background = "#0d9b75";
      }

      renderAll();
      ensureAILineups();

    }, error => {
      console.error("ROOM LISTENER ERROR:", error);
      setText("connectionStatus", "Connection error");
      toast(error.message);
    });

  } catch (error) {
    console.error("MATCH INITIALIZATION ERROR:", error);
    setText("connectionStatus", "Connection failed");
    toast(error.message);
  }
}

// ======================================================
// AI LINEUPS
// ======================================================

async function ensureAILineups() {
  if (!isHost || aiLineupUpdateRunning || !room) return;

  const match = getCurrentMatch();

  if (!match || match.status !== "SETUP") return;

  const updates = {};

  participatingTeams().forEach(team => {
    if (!isAI(team)) return;

    const existing = getLineup(team.id);

    if (existing.length === XI_SIZE) {
      if (match.readyTeams?.[team.id] !== true) {
        updates[`matchState.readyTeams.${team.id}`] = true;
      }

      return;
    }

    const firstEleven = getSquad(team)
      .slice(0, XI_SIZE)
      .map(item => String(item.playerId))
      .filter(id => playerById(id));

    if (firstEleven.length === XI_SIZE) {
      updates[`matchState.lineups.${team.id}`] = firstEleven;
      updates[`matchState.readyTeams.${team.id}`] = true;
    }
  });

  if (!Object.keys(updates).length) return;

  aiLineupUpdateRunning = true;

  try {
    await roomRef().update({
      ...updates,
      "matchState.updatedAt": Date.now()
    });
  } catch (error) {
    console.error("AI LINEUP ERROR:", error);
  } finally {
    aiLineupUpdateRunning = false;
  }
}

// ======================================================
// SETUP + OPPONENT
// ======================================================

function getSelectedOpponent() {
  return getTeam($("opponentSelect")?.value);
}

function getMatchOpponent() {
  const state = getCurrentMatch();

  const pairIds = [
    state?.teamAId,
    state?.teamBId,
    state?.battingTeamId,
    state?.bowlingTeamId
  ].filter(Boolean);

  const paired = pairIds.find(id => id !== myTeam?.id);

  if (paired) return getTeam(paired);

  if (
    state?.opponentTeamId &&
    state.opponentTeamId !== myTeam?.id
  ) {
    return getTeam(state.opponentTeamId);
  }

  return getSelectedOpponent() ||
    participatingTeams().find(team => team.id !== myTeam?.id) ||
    null;
}

function renderSetup() {
  const state = getCurrentMatch();

  if (!state || !myTeam) return;

  const teams = participatingTeams();
  const opponentSelect = $("opponentSelect");

  setText("roomCode", room?.roomCode || room?.id || roomId || "------");
  setText("sideRoomCode", room?.roomCode || room?.id || roomId || "------");
  setText("matchStatus", state.status || room.status || "SETUP");
  setText("myTeamName", myTeam.name);
  setText("lineupTeamName", myTeam.name);
  setText("myTeamPlayers", `Squad: ${getSquad(myTeam).length} players`);
  setText("sideTeamName", myTeam.name);
  setText(
    "myTeamEmblem",
    String(myTeam.name || "ATS").slice(0, 3).toUpperCase()
  );

  if (opponentSelect) {
    const previous = opponentSelect.value || state.opponentTeamId || "";

    opponentSelect.innerHTML =
      '<option value="">Select opponent</option>';

    teams.filter(team => team.id !== myTeam.id).forEach(team => {
      const option = document.createElement("option");

      option.value = team.id;
      option.textContent =
        team.name + (isAI(team) ? " (AI)" : "");

      opponentSelect.appendChild(option);
    });

    if ([...opponentSelect.options].some(option =>
      option.value === previous
    )) {
      opponentSelect.value = previous;
    }
  }

  const opponent = (
    isHost && state.status === "SETUP" && !state.tossWinnerId
      ? getSelectedOpponent()
      : null
  ) || getMatchOpponent() || getTeam(opponentSelect?.value);

  if (opponentSelect) {
    opponentSelect.disabled = !!state.tossWinnerId;
  }

  setText("teamBName", opponent?.name || "Select Opponent");

  setText(
    "opponentPlayers",
    opponent
      ? `Squad: ${getSquad(opponent).length} players`
      : "Waiting for selection"
  );

  setText("sideOpponentName", opponent?.name || "-");

  setText(
    "opponentEmblem",
    String(opponent?.name || "VS").slice(0, 3).toUpperCase()
  );

  setText(
    "squadTotal",
    `${getSquadPlayers(myTeam).length} players available`
  );

  renderXISelection();
  renderLineupStatus();
  renderToss();

  const matchStarted = ["LIVE", "COMPLETED"].includes(state.status);

  $("setupSection")?.classList.toggle("hidden", matchStarted);
  $("lineupSection")?.classList.toggle("hidden", matchStarted);

  $("liveMatchSection")?.classList.toggle(
    "hidden",
    !matchStarted || state.status === "COMPLETED"
  );

  $("resultSection")?.classList.toggle(
    "hidden",
    state.status !== "COMPLETED"
  );

  const pairReady = teamsReadyForToss(myTeam, opponent);
  const startButton = $("startMatchButton");

  const canStart =
    isHost &&
    state.status === "SETUP" &&
    pairReady &&
    !!state.tossWinnerId &&
    !!state.battingTeamId &&
    !!state.bowlingTeamId;

  if (startButton) {
    startButton.disabled = !canStart;
  }

  setText(
    "setupMessage",
    canStart
      ? "Both teams are ready. Start the match."
      : "Both teams must select their Playing XI and press Ready for Toss."
  );
}

async function saveOpponentSelection() {
  if (!isHost) {
    return toast("Only the host can choose the opponent team.");
  }

  const opponent = getSelectedOpponent();

  if (!opponent) return toast("Select an opponent team first.");
  if (opponent.id === myTeam.id) return toast("Choose a different team.");

  try {
    await roomRef().update({
      "matchState.opponentTeamId": opponent.id,
      "matchState.teamAId": myTeam.id,
      "matchState.teamBId": opponent.id,
      "matchState.updatedAt": Date.now()
    });

    toast(
      `${opponent.name} selected. Both teams can now choose their Playing XI.`
    );

  } catch (error) {
    toast("Unable to save opponent: " + error.message);
  }
}

function autoSelectXI() {
  if (!myTeam) return;

  if (isAI(myTeam) && !isHost) {
    return toast("Only host can manage an AI team.");
  }

  const squad = getSquadPlayers(myTeam);

  if (squad.length < XI_SIZE) {
    return toast("Your auction squad has fewer than 11 players.");
  }

  const sorted = [...squad].sort((a, b) =>
    Number(b.Overall_Rating || 0) -
    Number(a.Overall_Rating || 0)
  );

  selectedXI = sorted
    .slice(0, XI_SIZE)
    .map(player => String(player.Player_ID));

  xiDraftTeamId = myTeam.id;
  editingXI = true;

  renderXISelection();

  toast("Best-rated 11 selected. Press Ready for Toss to save.");
}

// ======================================================
// PLAYING XI
// ======================================================

function renderXISelection() {
  const container = $("squadSelection");

  if (!container || !myTeam) return;

  container.innerHTML = "";

  const saved = getLineup(myTeam.id).map(id => String(id));
  const squad = getSquadPlayers(myTeam);

  if (xiDraftTeamId !== myTeam.id) {
    xiDraftTeamId = myTeam.id;
    selectedXI = [...saved];
    editingXI = saved.length !== XI_SIZE;
  } else if (!editingXI) {
    const changed =
      saved.length !== selectedXI.length ||
      saved.some((id, index) => id !== selectedXI[index]);

    if (changed) selectedXI = [...saved];
  }

  if (!squad.length) {
    container.innerHTML =
      '<p class="empty-state">No players found in your auction squad.</p>';

    setText("selectedCount", "0 / 11");

    const saveButton = $("saveXIButton");

    if (saveButton) saveButton.disabled = true;

    return;
  }

  const savedXIExists = saved.length === XI_SIZE;
  const canManageAI = !isAI(myTeam) || isHost;
  const selectionLocked = savedXIExists && !editingXI;

  squad.forEach(player => {
    const id = String(player.Player_ID);
    const selected = selectedXI.includes(id);
    const order = selectedXI.indexOf(id);

    const label = document.createElement("label");

    label.className =
      "player-option" + (selected ? " selected" : "");

    const checkbox = document.createElement("input");

    checkbox.type = "checkbox";
    checkbox.checked = selected;
    checkbox.disabled = selectionLocked || !canManageAI;

    checkbox.addEventListener("change", () => {
      if (!editingXI) return;

      if (checkbox.checked) {
        if (selectedXI.length >= XI_SIZE) {
          checkbox.checked = false;
          toast("You can select only 11 players.");
          return;
        }

        if (!selectedXI.includes(id)) {
          selectedXI.push(id);
        }

      } else {
        selectedXI = selectedXI.filter(playerId => playerId !== id);
      }

      renderXISelection();
    });

    const details = document.createElement("span");

    details.innerHTML =
      `<strong>${escapeHTML(player.Player_Name)}</strong>` +
      `<small>${escapeHTML(player.Role)} · ${escapeHTML(player.Country)}</small>`;

    const number = document.createElement("span");

    number.className = "order-number";
    number.textContent = selected ? `#${order + 1}` : "";

    label.append(checkbox, details, number);
    container.appendChild(label);
  });

  setText("selectedCount", `${selectedXI.length} / 11`);

  const saveButton = $("saveXIButton");

  if (saveButton) {
    if (savedXIExists && !editingXI) {
      saveButton.textContent = "EDIT PLAYING XI";
      saveButton.disabled = !canManageAI;
    } else {
      saveButton.textContent = "READY FOR TOSS";
      saveButton.disabled =
        !canManageAI || selectedXI.length !== XI_SIZE;
    }
  }
}

async function savePlayingXI() {
  if (busy || !myTeam) return;

  if (isAI(myTeam) && !isHost) {
    return toast("Only the host can manage an AI team's Playing XI.");
  }

  const saved = getLineup(myTeam.id).map(id => String(id));

  if (saved.length === XI_SIZE && !editingXI) {
    editingXI = true;
    selectedXI = [...saved];

    try {
      await roomRef().update({
        [`matchState.readyTeams.${myTeam.id}`]: false,
        "matchState.updatedAt": Date.now()
      });
    } catch (error) {
      console.error("READY STATUS UPDATE ERROR:", error);
    }

    renderXISelection();

    toast("Edit your Playing XI, then press Ready for Toss again.");

    return;
  }

  if (selectedXI.length !== XI_SIZE) {
    return toast("Select exactly 11 players.");
  }

  const normalizedXI = selectedXI.map(id => String(id));

  if (new Set(normalizedXI).size !== XI_SIZE) {
    return toast("Duplicate players are not allowed.");
  }

  const squadIds = new Set(
    getSquad(myTeam).map(item => String(item.playerId))
  );

  if (normalizedXI.some(id => !squadIds.has(id))) {
    return toast("Only players from your auction squad can be selected.");
  }

  if (normalizedXI.some(id => !playerById(id))) {
    return toast("One or more selected players could not be found in players.csv.");
  }

  busy = true;

  const button = $("saveXIButton");

  if (button) button.disabled = true;

  let savedSuccessfully = false;

  try {
    await roomRef().update({
      [`matchState.lineups.${myTeam.id}`]: [...normalizedXI],
      [`matchState.readyTeams.${myTeam.id}`]: true,
      "matchState.updatedAt": Date.now()
    });

    selectedXI = [...normalizedXI];
    xiDraftTeamId = myTeam.id;
    editingXI = false;
    savedSuccessfully = true;

    toast("Playing XI saved. Ready for toss!");

  } catch (error) {
    toast("Unable to save XI: " + error.message);

  } finally {
    busy = false;

    if (!savedSuccessfully) {
      renderXISelection();
    }
  }
}

function renderLineupStatus() {
  const container = $("lineupStatus");

  if (!container) return;

  container.innerHTML = "";

  participatingTeams().forEach(team => {
    const ready =
      getLineup(team.id).length === XI_SIZE &&
      (
        isAI(team) ||
        getCurrentMatch()?.readyTeams?.[team.id] === true
      );

    const row = document.createElement("div");
    row.className = "lineup-status-row";

    const name = document.createElement("strong");
    name.textContent = team.name;

    const status = document.createElement("span");

    status.className = ready ? "ready-label" : "waiting-label";
    status.textContent = ready
      ? "✓ READY FOR TOSS"
      : "WAITING FOR XI";

    row.append(name, status);
    container.appendChild(row);
  });
}

// ======================================================
// TOSS
// ======================================================

function renderToss() {
  const state = getCurrentMatch();

  if (!state) return;

  const opponent = (
    isHost && state.status === "SETUP" && !state.tossWinnerId
      ? getSelectedOpponent()
      : null
  ) || getMatchOpponent() || getSelectedOpponent();

  const pairReady = teamsReadyForToss(myTeam, opponent);
  const hasToss = !!state.tossWinnerId;
  const winner = hasToss ? getTeam(state.tossWinnerId) : null;

  const canChoose =
    hasToss &&
    !state.tossDecision &&
    (
      winner?.ownerId === user?.uid ||
      (isHost && isAI(winner))
    );

  $("tossSection")?.classList.toggle(
    "hidden",
    !pairReady || state.status !== "SETUP"
  );

  const tossButton = $("tossButton");

  if (tossButton) {
    tossButton.classList.toggle("hidden", hasToss || !isHost);
    tossButton.disabled = !pairReady || !isHost;
  }

  $("chooseBat")?.classList.toggle("hidden", !canChoose);
  $("chooseBowl")?.classList.toggle("hidden", !canChoose);

  if (hasToss && state.tossDecision) {
    setText("tossResult", `${winner?.name || "Team"} won the toss`);

    setText(
      "tossDescription",
      `They elected to ${state.tossDecision === "BAT" ? "BAT FIRST" : "BOWL FIRST"}.`
    );

  } else if (hasToss) {
    setText("tossResult", `${winner?.name || "Team"} won the toss!`);

    setText(
      "tossDescription",
      canChoose
        ? "Choose whether to bat or bowl first."
        : "Waiting for toss winner to choose BAT or BOWL."
    );

  } else {
    setText(
      "tossResult",
      pairReady ? "Both teams are ready" : "Waiting for both teams"
    );

    setText(
      "tossDescription",
      pairReady
        ? "Host can conduct the toss."
        : "Both Playing XI selections must be ready first."
    );
  }
}

async function conductToss() {
  if (!isHost) {
    return toast("Only host can conduct the toss.");
  }

  const state = getCurrentMatch();
  const opponent = getSelectedOpponent() || getMatchOpponent();

  if (!teamsReadyForToss(myTeam, opponent)) {
    return toast("Both teams must be ready for toss.");
  }

  if (state?.tossWinnerId) {
    return toast("Toss has already been conducted.");
  }

  const winnerId = Math.random() < 0.5
    ? myTeam.id
    : opponent.id;

  try {
    await roomRef().update({
      "matchState.opponentTeamId": opponent.id,
      "matchState.teamAId": myTeam.id,
      "matchState.teamBId": opponent.id,
      "matchState.tossWinnerId": winnerId,
      "matchState.tossDecision": null,
      "matchState.updatedAt": Date.now()
    });

    toast(`${getTeam(winnerId)?.name || "Team"} won the toss!`);

  } catch (error) {
    toast("Toss failed: " + error.message);
  }
}

async function chooseTossDecision(decision) {
  if (!["BAT", "BOWL"].includes(decision)) return;

  const state = getCurrentMatch();

  if (!state?.tossWinnerId || state.tossDecision) return;

  const winner = getTeam(state.tossWinnerId);

  if (
    winner?.ownerId !== user?.uid &&
    !(isHost && isAI(winner))
  ) {
    return toast("Only the toss-winning team can make this decision.");
  }

  const opponentId =
    getMatchOpponent()?.id ||
    getSelectedOpponent()?.id;

  if (!opponentId) {
    return toast("Opponent team is missing.");
  }

  const battingTeamId = decision === "BAT"
    ? state.tossWinnerId
    : (
      state.tossWinnerId === myTeam.id
        ? opponentId
        : myTeam.id
    );

  const bowlingTeamId = decision === "BOWL"
    ? state.tossWinnerId
    : (
      state.tossWinnerId === myTeam.id
        ? opponentId
        : myTeam.id
    );

  try {
    await roomRef().update({
      "matchState.tossDecision": decision,
      "matchState.battingTeamId": battingTeamId,
      "matchState.bowlingTeamId": bowlingTeamId,
      "matchState.opponentTeamId": opponentId,
      "matchState.updatedAt": Date.now()
    });

    toast(`Toss decision saved: ${decision} first.`);

  } catch (error) {
    toast(error.message);
  }
}

// ======================================================
// INNINGS DATA
// ======================================================

function createInningsState(
  number,
  battingTeamId,
  bowlingTeamId,
  target = null
) {
  return {
    number,
    battingTeamId,
    bowlingTeamId,
    target,

    score: 0,
    wickets: 0,
    balls: 0,

    extras: 0,
    wides: 0,
    noBalls: 0,

    battingStats: {},
    bowlingStats: {},

    strikerId: null,
    nonStrikerId: null,
    currentBowlerId: null,

    nextBatterIndex: 2,
    lastBowlerId: null,

    completed: false,

    events: [],
    undoStack: [],

    deliveryCount: 0,

    currentOverRuns: 0,
    currentOverWickets: 0,
    currentOverExtras: 0,
    currentOverBalls: 0,

    // Stores every delivery in the current over.
    currentOverSummary: [],

    // Completed over summaries and their ball-by-ball records.
    overHistory: []
  };
}

function createMatchState(state) {
  return {
    ...state,
    status: "LIVE",
    innings: 1,

    current: createInningsState(
      1,
      state.battingTeamId,
      state.bowlingTeamId
    ),

    inningsHistory: [],
    result: null,
    updatedAt: Date.now()
  };
}

async function startMatch() {
  if (!isHost) {
    return toast("Only host can start the match.");
  }

  const state = getCurrentMatch();
  const opponent = getMatchOpponent() || getSelectedOpponent();

  if (!state?.battingTeamId || !state?.bowlingTeamId) {
    return toast("Complete the toss first.");
  }

  if (!opponent) {
    return toast("Select an opponent.");
  }

  if (!teamsReadyForToss(myTeam, opponent)) {
    return toast("Both teams must press Ready for Toss after selecting 11 players.");
  }

  const pair = [myTeam, opponent];

  if (
    !pair.some(team => team.id === state.battingTeamId) ||
    !pair.some(team => team.id === state.bowlingTeamId) ||
    state.battingTeamId === state.bowlingTeamId
  ) {
    return toast("Invalid batting and bowling teams.");
  }

  try {
    const match = createMatchState(state);

    await roomRef().update({
      matchState: match,
      status: "MATCH_LIVE"
    });

    toast("Match started!");

  } catch (error) {
    toast("Unable to start: " + error.message);
  }
}

// ======================================================
// PLAYER SELECT HELPERS
// ======================================================

function createSelectOptions(select, ids, selectedId = "") {
  if (!select) return;

  select.innerHTML = "";

  ids.forEach(id => {
    const player = playerById(id);

    if (!player) return;

    const option = document.createElement("option");

    option.value = String(id);
    option.textContent = player.Player_Name;

    select.appendChild(option);
  });

  if (
    [...select.options].some(option =>
      option.value === String(selectedId)
    )
  ) {
    select.value = String(selectedId);
  }
}

function availableBatters(state) {
  const lineup = currentLineup(state.battingTeamId);
  const alreadyUsed = new Set(
    Object.keys(state.battingStats || {})
  );

  return lineup
    .slice(state.nextBatterIndex)
    .filter(id => !alreadyUsed.has(String(id)))
    .map(id => String(id));
}

function availableBowlers(state) {
  return currentLineup(state.bowlingTeamId).filter(id => {
    const stats = getBowlingStats(state, id);

    return stats.balls < MAX_BOWLER_OVERS * 6 &&
      String(id) !== String(state.lastBowlerId);
  });
}

// ======================================================
// PLAYER SELECTION DISPLAY
// ======================================================

function renderPlayerSelection() {
  const state = currentInnings();

  if (!state || state.completed) return;

  const battingXI = currentLineup(state.battingTeamId);

  const needsOpening =
    !state.strikerId &&
    !state.nonStrikerId &&
    state.balls === 0 &&
    state.wickets === 0;

  const needsNextBatter =
    (!state.strikerId || !state.nonStrikerId) &&
    state.wickets > 0;

  const needsBowler =
    !!state.strikerId &&
    !!state.nonStrikerId &&
    !state.currentBowlerId;

  const canBat = canControlTeam(state.battingTeamId);
  const canBowl = canControlTeam(state.bowlingTeamId);

  $("openingSelectionPanel")?.classList.toggle(
    "hidden",
    !needsOpening || !canBat
  );

  $("nextBatterPanel")?.classList.toggle(
    "hidden",
    !needsNextBatter || !canBat
  );

  $("nextBowlerPanel")?.classList.toggle(
    "hidden",
    !needsBowler || !canBowl
  );

  if (needsOpening && canBat) {
    const openers = battingXI.slice(0, 2);

    createSelectOptions(
      $("strikerSelect"),
      openers,
      openers[0]
    );

    createSelectOptions(
      $("nonStrikerSelect"),
      openers,
      openers[1]
    );

    const button = $("confirmOpeningButton");

    if (button) {
      button.disabled = openers.length !== 2;
    }
  }

  if (needsNextBatter && canBat) {
    const available = availableBatters(state);

    createSelectOptions(
      $("nextBatterSelect"),
      available
    );

    const button = $("confirmNextBatterButton");

    if (button) {
      button.disabled = available.length === 0;
    }

    setText(
      "wicketMessage",
      available.length
        ? `Wicket ${state.wickets} has fallen. Choose the next batter.`
        : "No eligible batter remaining."
    );
  }

  if (needsBowler && canBowl) {
    const available = availableBowlers(state);

    createSelectOptions(
      $("nextBowlerSelect"),
      available
    );

    const button = $("confirmNextBowlerButton");

    if (button) {
      button.disabled = available.length === 0;
    }
  }

  setText(
    "selectionHint",
    needsOpening
      ? "Batting team: select the opening batters. Bowling team: select the first bowler."
      : needsNextBatter && needsBowler
        ? "Select the incoming batter and the next over's bowler."
        : needsNextBatter
          ? "Batting team: select the next batter."
          : needsBowler
            ? "Bowling team: select the next over's bowler."
            : "Match is in progress."
  );
}

// ======================================================
// FIRESTORE PLAYER SELECTION
// ======================================================

async function updateCurrentInnings(mutator, controllingTeamId) {
  if (
    !controllingTeamId ||
    !canControlTeam(controllingTeamId)
  ) {
    throw new Error("Only the team owner can make this player selection.");
  }

  const ref = roomRef();

  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(ref);

    if (!snapshot.exists) {
      throw new Error("Room not found.");
    }

    const data = snapshot.data();
    const match = clone(data.matchState);

    if (!match || match.status !== "LIVE") {
      throw new Error("Match is not live.");
    }

    const state = clone(match.current);

    mutator(state, match);

    match.current = state;
    match.updatedAt = Date.now();

    transaction.update(ref, {
      matchState: match
    });
  });
}

// ======================================================
// OPENING BATTERS
// ======================================================

async function confirmOpeningPlayers() {
  const strikerId = $("strikerSelect")?.value;
  const nonStrikerId = $("nonStrikerSelect")?.value;

  if (!strikerId || !nonStrikerId) {
    return toast("Select the striker and non-striker.");
  }

  if (strikerId === nonStrikerId) {
    return toast("Striker and non-striker must be different.");
  }

  const state = currentInnings();

  if (!state) return;

  const firstTwo = currentLineup(state.battingTeamId).slice(0, 2);

  if (
    !firstTwo.includes(strikerId) ||
    !firstTwo.includes(nonStrikerId)
  ) {
    return toast("Opening batters must be the first two players in your saved XI.");
  }

  try {
    await updateCurrentInnings(current => {
      if (
        current.strikerId ||
        current.nonStrikerId ||
        current.currentBowlerId
      ) {
        throw new Error("Opening players already selected.");
      }

      current.strikerId = strikerId;
      current.nonStrikerId = nonStrikerId;

      current.battingStats[strikerId] = {
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        dismissal: "not out"
      };

      current.battingStats[nonStrikerId] = {
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        dismissal: "not out"
      };

    }, state.battingTeamId);

    toast("Opening batters confirmed. Waiting for bowler selection.");

  } catch (error) {
    toast(error.message);
  }
}

// ======================================================
// NEXT BATTER - ONLY AFTER WICKET
// ======================================================

async function confirmNextBatter() {
  const batterId = $("nextBatterSelect")?.value;

  if (!batterId) {
    return toast("No available batter.");
  }

  try {
    await updateCurrentInnings(state => {
      if (state.strikerId && state.nonStrikerId) {
        throw new Error("No batter position is waiting.");
      }

      const lineup = currentLineup(state.battingTeamId);
      const expectedId = lineup[state.nextBatterIndex];

      if (!expectedId) {
        throw new Error("No batters remaining in the Playing XI.");
      }

      if (String(batterId) !== String(expectedId)) {
        throw new Error("The next batter must follow the saved Playing XI order.");
      }

      if (state.battingStats[batterId]) {
        throw new Error("This batter has already played.");
      }

      if (!state.strikerId) {
        state.strikerId = batterId;
      } else if (!state.nonStrikerId) {
        state.nonStrikerId = batterId;
      } else {
        throw new Error("No batter position is waiting.");
      }

      state.battingStats[batterId] = {
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        dismissal: "not out"
      };

      state.nextBatterIndex++;

    }, currentInnings()?.battingTeamId);

    toast("Next batter added. Continue the current over.");

  } catch (error) {
    toast(error.message);
  }
}

// ======================================================
// NEXT OVER BOWLER
// ======================================================

async function confirmNextBowler() {
  const bowlerId = $("nextBowlerSelect")?.value;

  if (!bowlerId) {
    return toast("Select a bowler.");
  }

  try {
    await updateCurrentInnings(state => {
      if (state.currentBowlerId) {
        throw new Error("Current over is not finished.");
      }

      if (
        state.balls > 0 &&
        state.balls % 6 !== 0
      ) {
        throw new Error("Select a bowler only at the start of an over.");
      }

      const eligible = availableBowlers(state);

      if (!eligible.some(id => String(id) === String(bowlerId))) {
        throw new Error("Bowler is not eligible. Check the 4-over limit and previous over.");
      }

      state.currentBowlerId = bowlerId;

      if (!state.bowlingStats[bowlerId]) {
        state.bowlingStats[bowlerId] = {
          balls: 0,
          runs: 0,
          wickets: 0,
          wides: 0,
          noBalls: 0
        };
      }

    }, currentInnings()?.bowlingTeamId);

    toast("Bowler selected. Start the over!");

  } catch (error) {
    toast(error.message);
  }
}

// ======================================================
// PLAYER-RATING BASED BALL ENGINE
// ======================================================

function randomNumber(min, max) {
  return Math.random() * (max - min) + min;
}

function weightedPick(items) {
  const total = items.reduce((sum, item) => sum + item.weight, 0);

  let roll = Math.random() * total;

  for (const item of items) {
    roll -= item.weight;

    if (roll <= 0) {
      return item.value;
    }
  }

  return items[items.length - 1].value;
}

function calculateBallOutcome(state) {
  const strikerId = state.strikerId;
  const bowlerId = state.currentBowlerId;

  const battingRating = playerRating(
    strikerId,
    "Batting_Rating"
  );

  const bowlingRating = playerRating(
    bowlerId,
    "Bowling_Rating"
  );

  const fieldingRating = playerRating(
    bowlerId,
    "Fielding_Rating"
  );

  const advantage = battingRating - bowlingRating;

  const wicketChance = Math.max(
    2,
    Math.min(22, 9 - advantage * 0.12 + (fieldingRating - 50) * 0.035)
  );

  const boundaryChance = Math.max(
    5,
    Math.min(40, 18 + advantage * 0.22)
  );

  const sixChance = Math.max(
    1,
    Math.min(18, 5 + advantage * 0.12)
  );

  const fourChance = Math.max(
    3,
    Math.min(25, boundaryChance - sixChance * 0.45)
  );

  const dotChance = Math.max(
    8,
    Math.min(55, 34 - advantage * 0.25)
  );

  const oneChance = Math.max(
    8,
    Math.min(35, 23 + advantage * 0.06)
  );

  const twoChance = Math.max(
    2,
    Math.min(18, 8 + advantage * 0.08)
  );

  const threeChance = 2.5;

  const extraChance = Math.max(
    1,
    Math.min(8, 3.5 + (50 - bowlingRating) * 0.035)
  );

  const outcome = weightedPick([
    { value: "W", weight: wicketChance },
    { value: "0", weight: dotChance },
    { value: "1", weight: oneChance },
    { value: "2", weight: twoChance },
    { value: "3", weight: threeChance },
    { value: "4", weight: fourChance },
    { value: "6", weight: sixChance },
    { value: "WD", weight: extraChance * 0.65 },
    { value: "NB", weight: extraChance * 0.35 }
  ]);

  if (outcome === "WD" || outcome === "NB") {
    return {
      type: outcome,
      runs: Math.random() < 0.7 ? 0 : 1
    };
  }

  return {
    type: outcome,
    runs: 0
  };
}

// ======================================================
// SINGLE DELIVERY SIMULATION
// ======================================================

function applySimulatedDelivery(state, outcome) {
  const strikerId = state.strikerId;
  const bowlerId = state.currentBowlerId;

  const batter = state.battingStats[strikerId];
  const bowler = state.bowlingStats[bowlerId];

  let totalRuns = 0;
  let legalBall = true;
  let wicket = false;
  let batterRuns = 0;
  let commentary = "";

  if (outcome.type === "WD") {
    legalBall = false;

    totalRuns = 1 + Number(outcome.runs || 0);

    state.wides += totalRuns;
    state.extras += totalRuns;

    bowler.wides += totalRuns;
    bowler.runs += totalRuns;

    state.currentOverExtras += totalRuns;

    commentary = `Wide · ${totalRuns} extras`;

  } else if (outcome.type === "NB") {
    legalBall = false;

    totalRuns = 1 + Number(outcome.runs || 0);
    batterRuns = Number(outcome.runs || 0);

    state.noBalls += 1;
    state.extras += 1;

    bowler.noBalls += 1;
    bowler.runs += totalRuns;

    batter.runs += batterRuns;

    if (batterRuns === 4) batter.fours++;
    if (batterRuns === 6) batter.sixes++;

    state.currentOverExtras += 1;

    commentary = `No ball · ${totalRuns} run${totalRuns === 1 ? "" : "s"}`;

  } else if (outcome.type === "W") {
    legalBall = true;
    wicket = true;

    batter.balls++;
    batter.out = true;
    batter.dismissal = `b ${playerName(bowlerId)}`;

    state.wickets++;

    bowler.wickets++;
    bowler.balls++;

    state.currentOverWickets++;

    commentary = `WICKET · ${playerName(strikerId)} out`;

  } else {
    const runs = Number(outcome.type);

    totalRuns = runs;
    batterRuns = runs;

    batter.runs += runs;
    batter.balls++;

    bowler.runs += runs;
    bowler.balls++;

    if (runs === 4) batter.fours++;
    if (runs === 6) batter.sixes++;

    commentary = runs === 0
      ? "Dot ball"
      : `${runs} run${runs === 1 ? "" : "s"}`;
  }

  state.score += totalRuns;
  state.currentOverRuns += totalRuns;
  state.currentOverBalls++;

  // Capture the delivery before advancing the legal-ball count.
  const overNumber = Math.floor(state.balls / 6) + 1;
  const ballNumber = (state.balls % 6) + 1;

  if (legalBall) {
    state.balls++;
  }

  // Save every delivery for the over-by-over ball boxes.
  // Wides and no-balls are saved as extra delivery boxes.
  if (!Array.isArray(state.currentOverSummary)) {
    state.currentOverSummary = [];
  }

  let resultLabel = String(outcome.type);

  if (outcome.type === "WD") {
    resultLabel = totalRuns > 1
      ? `WD+${totalRuns - 1}`
      : "WD";
  } else if (outcome.type === "NB") {
    resultLabel = totalRuns > 1
      ? `NB+${totalRuns - 1}`
      : "NB";
  }

  state.currentOverSummary.push({
    over: overNumber,
    ball: ballNumber,
    label: `${overNumber}.${ballNumber}`,
    result: resultLabel,
    runs: totalRuns,
    legalBall,
    wicket,
    batterId: strikerId,
    bowlerId,
    commentary
  });

  if (!wicket && totalRuns % 2 === 1) {
    swapStrike(state);
  }

  if (wicket) {
    state.strikerId = null;
  }

  const overEnded =
    legalBall &&
    state.balls > 0 &&
    state.balls % 6 === 0;

  return {
    wicket,
    overEnded,
    legalBall,
    totalRuns,
    commentary
  };
}

// ======================================================
// STRIKE ROTATION
// ======================================================

function swapStrike(state) {
  const temp = state.strikerId;

  state.strikerId = state.nonStrikerId;
  state.nonStrikerId = temp;
}

// ======================================================
// OVER SUMMARY
// ======================================================

function finishOver(state) {
  const overNumber = Math.ceil(state.balls / 6);

  const summary = {
    over: overNumber,
    runs: Number(state.currentOverRuns || 0),
    wickets: Number(state.currentOverWickets || 0),
    extras: Number(state.currentOverExtras || 0),
    balls: Number(state.currentOverBalls || 0),
    bowlerId: state.currentBowlerId,
    text: `${state.currentOverRuns}/${state.currentOverWickets}`,

    // Preserve the six-ball sequence and any extra deliveries.
    deliveries: Array.isArray(state.currentOverSummary)
      ? state.currentOverSummary.map(delivery => ({ ...delivery }))
      : []
  };

  state.overHistory = Array.isArray(state.overHistory)
    ? state.overHistory
    : [];

  state.overHistory.push(summary);

  state.events = Array.isArray(state.events)
    ? state.events
    : [];

  state.events.unshift({
    over: overNumber,
    label: "OVER",
    text:
      `Over ${overNumber}: ${summary.runs} runs, ` +
      `${summary.wickets} wicket(s). ` +
      `Bowler: ${playerName(summary.bowlerId)}`,
    time: Date.now()
  });

  state.events = state.events.slice(0, 100);

  state.lastBowlerId = state.currentBowlerId;
  state.currentBowlerId = null;

  state.currentOverRuns = 0;
  state.currentOverWickets = 0;
  state.currentOverExtras = 0;
  state.currentOverBalls = 0;
  state.currentOverSummary = [];
}

// ======================================================
// INNINGS COMPLETION
// ======================================================

function finishInningsIfNeeded(state, match) {
  const oversFinished = state.balls >= MAX_OVERS * 6;
  const allOut = state.wickets >= MAX_WICKETS;

  const chaseFinished =
    state.number === 2 &&
    state.target !== null &&
    state.score >= state.target;

  if (!oversFinished && !allOut && !chaseFinished) {
    return;
  }

  state.completed = true;
  state.currentBowlerId = null;

  if (state.number !== 2) return;

  const first = match.inningsHistory[0];

  if (!first) {
    throw new Error("First innings data is missing.");
  }

  let result;

  if (state.score >= state.target) {
    const wicketsRemaining = MAX_WICKETS - state.wickets;

    result =
      `${getTeam(state.battingTeamId)?.name || "Chasing team"} won by ` +
      `${wicketsRemaining} wickets.`;

  } else if (state.score === first.score) {
    result = "Match tied.";

  } else {
    const margin = first.score - state.score;

    result =
      `${getTeam(first.battingTeamId)?.name || "First innings team"} ` +
      `won by ${margin} runs.`;
  }

  match.status = "COMPLETED";
  match.result = result;
}

// ======================================================
// SIMULATE ONE OVER
// ======================================================

async function playAutomaticOver() {
  const visibleState = currentInnings();

  if (!visibleState || visibleState.completed || busy) return;

  if (!canOperateMatch()) {
    return toast("Only a participating team owner or host can simulate the over.");
  }

  if (
    !visibleState.strikerId ||
    !visibleState.nonStrikerId ||
    !visibleState.currentBowlerId
  ) {
    return toast("Select the batters and bowler before starting the over.");
  }

  if (visibleState.wickets >= MAX_WICKETS) {
    return toast("All wickets have fallen.");
  }

  busy = true;

  try {
    const ref = roomRef();

    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) {
        throw new Error("Room not found.");
      }

      const data = snapshot.data();
      const match = clone(data.matchState);

      if (!canOperateMatchData(data, match)) {
        throw new Error("Only a participating team owner or host can simulate the over.");
      }

      if (!match || match.status !== "LIVE") {
        throw new Error("Match is not active.");
      }

      const state = match.current;

      if (!state || state.completed) {
        throw new Error("This innings is completed.");
      }

      if (
        !state.strikerId ||
        !state.nonStrikerId ||
        !state.currentBowlerId
      ) {
        throw new Error("Batters and bowler must be selected.");
      }

      const currentDeliveryCount = Number(state.deliveryCount || 0);
      const expectedCount = Number(
        visibleState.deliveryCount ??
        visibleState.events?.length ??
        0
      );

      if (currentDeliveryCount !== expectedCount) {
        throw new Error("The match has updated. Please try again.");
      }

      // Never copy undoStack into an undo snapshot.
      // This prevents recursively nested Firestore data.
      const previousState = clone(state);
      delete previousState.undoStack;
      const previousMatchStatus = match.status;

      let wicketDuringOver = false;
      let legalBallsPlayed = 0;
      let totalRunsThisAction = 0;

      // Continue only for the remaining legal balls in this over.
      // This also supports resuming after a wicket mid-over.
      const legalBallsRemaining = 6 - (state.balls % 6);

      while (
        legalBallsPlayed < legalBallsRemaining &&
        state.balls < MAX_OVERS * 6 &&
        state.wickets < MAX_WICKETS &&
        !state.completed
      ) {
        if (!state.strikerId || !state.nonStrikerId) {
          break;
        }

        const outcome = calculateBallOutcome(state);
        const result = applySimulatedDelivery(state, outcome);

        state.deliveryCount++;

        totalRunsThisAction += result.totalRuns;

        if (result.legalBall) {
          legalBallsPlayed++;
        }

        if (result.wicket) {
          wicketDuringOver = true;
          break;
        }

        if (
          state.number === 2 &&
          state.target !== null &&
          state.score >= state.target
        ) {
          break;
        }
      }

      const overComplete =
        state.balls > 0 &&
        state.balls % 6 === 0;

      if (overComplete) {
        swapStrike(state);
        finishOver(state);
      }

      finishInningsIfNeeded(state, match);

      // Keep a bounded, flat undo history.
      const safeUndoStack = Array.isArray(state.undoStack)
        ? state.undoStack.slice(-MAX_UNDO).map(entry => {
            const saved = clone(entry?.current || {});
            delete saved.undoStack;

            return {
              current: saved,
              matchStatus: entry?.matchStatus || "LIVE"
            };
          })
        : [];

      safeUndoStack.push({
        current: previousState,
        matchStatus: previousMatchStatus
      });

      state.undoStack = safeUndoStack.slice(-MAX_UNDO);

      match.current = state;
      match.updatedAt = Date.now();

      transaction.update(ref, {
        matchState: match,
        status: match.status === "COMPLETED"
          ? "MATCH_COMPLETED"
          : "MATCH_LIVE"
      });

      if (wicketDuringOver) {
        console.log("Wicket during over. Waiting for next batter.");
      }
    });

    const updated = currentInnings();

    if (updated) {
      if (updated.completed) {
        toast("Innings completed!");
      } else if (
        updated.wickets > visibleState.wickets
      ) {
        toast("WICKET! Select the next batter to continue the over.");
      } else if (
        updated.balls > 0 &&
        updated.balls % 6 === 0
      ) {
        toast("Over completed. Select the next bowler.");
      } else {
        toast("Over simulation updated.");
      }
    }

  } catch (error) {
    console.error("OVER SIMULATION ERROR:", error);
    toast(error.message);

  } finally {
    busy = false;
  }
}

// ======================================================
// UNDO LAST OVER ACTION
// ======================================================

async function undoLastBall() {
  if (!canOperateMatch() || busy) return;

  busy = true;

  try {
    const ref = roomRef();

    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) {
        throw new Error("Room not found.");
      }

      const data = snapshot.data();
      const match = clone(data.matchState);

      if (!canOperateMatchData(data, match)) {
        throw new Error("Only a participating team owner or host can undo.");
      }

      if (!match?.current) {
        throw new Error("Match data is missing.");
      }

      const state = match.current;
      const undoStack = Array.isArray(state.undoStack)
        ? [...state.undoStack]
        : [];

      if (!undoStack.length) {
        throw new Error("No action available to undo.");
      }

      const previous = undoStack.pop();

      if (!previous?.current || typeof previous.current !== "object") {
        throw new Error("Undo data is invalid. Continue the match without undo.");
      }

      const restoredState = clone(previous.current);
      delete restoredState.undoStack;
      restoredState.undoStack = undoStack;

      match.current = restoredState;
      match.status = previous.matchStatus || "LIVE";
      match.updatedAt = Date.now();

      transaction.update(ref, {
        matchState: match,
        status: match.status === "COMPLETED"
          ? "MATCH_COMPLETED"
          : "MATCH_LIVE"
      });
    });

    toast("Last over action undone.");

  } catch (error) {
    toast(error.message);

  } finally {
    busy = false;
  }
}

// ======================================================
// SECOND INNINGS
// ======================================================

async function startSecondInnings() {
  if (!isHost || busy) return;

  busy = true;

  try {
    const ref = roomRef();

    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) {
        throw new Error("Room not found.");
      }

      const data = snapshot.data();
      const match = clone(data.matchState);
      const first = match?.current;

      if (
        !first ||
        !first.completed ||
        match.innings !== 1
      ) {
        throw new Error("First innings is not completed.");
      }

      match.inningsHistory = match.inningsHistory || [];
      match.inningsHistory.push(clone(first));
      match.innings = 2;

      match.current = createInningsState(
        2,
        first.bowlingTeamId,
        first.battingTeamId,
        first.score + 1
      );

      match.status = "LIVE";
      match.result = null;
      match.updatedAt = Date.now();

      transaction.update(ref, {
        matchState: match,
        status: "MATCH_LIVE"
      });
    });

    toast("Second innings started. Select opening batters.");

  } catch (error) {
    toast(error.message);

  } finally {
    busy = false;
  }
}

// ======================================================
// SCOREBOARD
// ======================================================

function renderScoreboard() {
  const state = currentInnings();
  const match = getCurrentMatch();

  if (!state || !match) return;

  const batting = getBattingTeam(state);

  setText(
    "currentInnings",
    state.number === 1 ? "FIRST INNINGS" : "SECOND INNINGS"
  );

  setText(
    "battingTeamName",
    batting?.name || "Batting Team"
  );

  setText(
    "score",
    `${state.score}/${state.wickets}`
  );

  setText(
    "overs",
    `${formatOvers(state.balls)} / 20`
  );

  setText("sideOvers", formatOvers(state.balls));
  setText("sideInnings", String(state.number || match.innings || 1));
  setText("sideRunRate", runsPerOver(state.score, state.balls));
  setText("runRate", runsPerOver(state.score, state.balls));
  setText("extrasScore", state.extras);

  setText(
    "remainingText",
    `${Math.max(0, 120 - state.balls)} balls`
  );

  if (state.target !== null) {
    setText("targetLabel", "TARGET");
    setText("targetText", state.target);

    const runsNeeded = Math.max(0, state.target - state.score);
    const ballsLeft = Math.max(0, 120 - state.balls);

    setText(
      "requiredText",
      `${runsNeeded} runs from ${ballsLeft} balls`
    );

  } else {
    setText("targetLabel", "TARGET");
    setText("targetText", "—");
    setText("requiredText", "First innings");
  }

  const progress = $("scoreProgressBar");

  if (progress) {
    progress.style.width =
      `${Math.min(100, (state.balls / 120) * 100)}%`;
  }

  setText(
    "overIndicator",
    state.completed
      ? "INNINGS COMPLETE"
      : `OVER ${Math.floor(state.balls / 6) + 1}`
  );

  $("startSecondInningsBtn")?.classList.toggle(
    "hidden",
    !(isHost && state.completed && match.innings === 1)
  );

  $("completeMatchBtn")?.classList.toggle(
    "hidden",
    !(match.innings === 2 && match.status === "COMPLETED")
  );

  renderOverSummary(state);
}

// ======================================================
// OVER SUMMARY DISPLAY - SIX BALL BOXES
// ======================================================

function ensureOverSummaryStyles() {
  if ($("overSummaryStyles")) return;

  const style = document.createElement("style");

  style.id = "overSummaryStyles";

  style.textContent = `
    .over-summary-panel {
      width: 100%;
      margin: 18px 0;
      padding: 18px;
      border: 1px solid rgba(100, 116, 139, .18);
      border-radius: 16px;
      background: #ffffff;
      box-shadow: 0 8px 24px rgba(15, 23, 42, .055);
      box-sizing: border-box;
    }

    .over-summary-panel h3 {
      margin: 0 0 16px;
      font-size: 15px;
      font-weight: 800;
      letter-spacing: .08em;
      color: #172b45;
    }

    .over-summary-row {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 14px 0;
      border-bottom: 1px solid #edf1f6;
    }

    .over-summary-row:last-child {
      border-bottom: 0;
    }

    .over-summary-heading {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
    }

    .over-summary-heading > div {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }

    .over-summary-heading strong {
      color: #172b45;
      font-size: 13px;
      font-weight: 800;
    }

    .over-summary-heading small {
      color: #748398;
      font-size: 11px;
    }

    .over-summary-total {
      white-space: nowrap;
      color: #172b45;
      font-size: 15px;
      font-weight: 900;
    }

    .over-balls-grid {
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: 8px;
      width: 100%;
    }

    .over-ball {
      min-width: 0;
      min-height: 58px;
      padding: 8px 3px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 5px;
      border: 1px solid #e5ebf2;
      border-radius: 10px;
      background: #f5f8fc;
      box-sizing: border-box;
      transition: transform .18s ease, box-shadow .18s ease;
    }

    .over-ball:hover {
      transform: translateY(-2px);
      box-shadow: 0 5px 12px rgba(15, 23, 42, .08);
    }

    .over-ball small {
      color: #8492a5;
      font-size: 9px;
      font-weight: 700;
      line-height: 1;
    }

    .over-ball strong {
      color: #263a53;
      font-size: 17px;
      font-weight: 900;
      line-height: 1;
      overflow-wrap: anywhere;
    }

    .over-ball.is-dot {
      background: #f1f4f8;
    }

    .over-ball.is-four {
      border-color: #b9e6d5;
      background: #e8f8f1;
    }

    .over-ball.is-four strong {
      color: #08784f;
    }

    .over-ball.is-six {
      border-color: #a9dff1;
      background: #e8f7fc;
    }

    .over-ball.is-six strong {
      color: #087da8;
    }

    .over-ball.is-wicket {
      border-color: #f2b9bd;
      background: #fff0f0;
    }

    .over-ball.is-wicket strong {
      color: #c62828;
    }

    .over-ball.is-extra {
      border-color: #f2d49d;
      background: #fff8e8;
    }

    .over-ball.is-extra strong {
      color: #9a6400;
      font-size: 13px;
    }

    .over-ball.is-empty {
      border-style: dashed;
      background: #fafbfd;
    }

    .over-ball.is-empty strong {
      color: #c5ced9;
      font-weight: 500;
    }

    .over-summary-current {
      border-left: 3px solid #00a9d6;
      padding-left: 12px;
    }

    .over-summary-live-label {
      color: #0788ac;
      font-size: 10px;
      font-weight: 800;
      letter-spacing: .07em;
    }

    @media (max-width: 480px) {
      .over-summary-panel {
        padding: 13px;
      }

      .over-balls-grid {
        gap: 5px;
      }

      .over-ball {
        min-height: 52px;
        border-radius: 8px;
      }

      .over-ball strong {
        font-size: 15px;
      }

      .over-ball small {
        font-size: 8px;
      }
    }
  `;

  document.head.appendChild(style);
}

function renderOverSummary(state) {
  ensureOverSummaryStyles();

  const history = Array.isArray(state.overHistory)
    ? state.overHistory
    : [];

  let container = $("overSummary");

  if (!container) {
    const anchor =
      $("commentary")?.parentElement ||
      $("commentary")?.closest(".section-panel") ||
      document.querySelector(".scoring-area");

    if (!anchor) return;

    container = document.createElement("div");
    container.id = "overSummary";
    container.className = "over-summary-panel";

    anchor.insertBefore(container, anchor.firstChild);
  }

  function renderBallBoxes(deliveries, overNumber) {
    const list = Array.isArray(deliveries)
      ? deliveries
      : [];

    const boxes = list.map(delivery => {
      const result = String(delivery.result ?? "0");

      let className = "over-ball";

      if (delivery.wicket || result === "W") {
        className += " is-wicket";
      } else if (result === "4") {
        className += " is-four";
      } else if (result === "6") {
        className += " is-six";
      } else if (
        result.startsWith("WD") ||
        result.startsWith("NB")
      ) {
        className += " is-extra";
      } else if (result === "0") {
        className += " is-dot";
      }

      return `
        <div class="${className}" title="${escapeHTML(delivery.commentary || result)}">
          <small>${escapeHTML(delivery.label || `${overNumber}.${delivery.ball || ""}`)}</small>
          <strong>${escapeHTML(result)}</strong>
        </div>
      `;
    });

    // Keep six visible slots even while the over is in progress.
    while (boxes.length < 6) {
      const index = boxes.length + 1;

      boxes.push(`
        <div class="over-ball is-empty">
          <small>${overNumber}.${index}</small>
          <strong>·</strong>
        </div>
      `);
    }

    return boxes.join("");
  }

  function renderOverCard(item, isCurrent = false) {
    const overNumber = Number(item.over || 0);
    const deliveries = Array.isArray(item.deliveries)
      ? item.deliveries
      : [];

    const bowler = item.bowlerId
      ? playerName(item.bowlerId)
      : "Bowler";

    const statusLabel = isCurrent
      ? state.completed
        ? "INNINGS COMPLETE"
        : "IN PROGRESS"
      : "COMPLETED";

    return `
      <div class="over-summary-row ${isCurrent ? "over-summary-current" : ""}">
        <div class="over-summary-heading">
          <div>
            <strong>
              OVER ${overNumber}
              ${isCurrent
                ? `<span class="over-summary-live-label"> · ${statusLabel}</span>`
                : ""}
            </strong>
            <small>${escapeHTML(bowler)}</small>
          </div>

          <strong class="over-summary-total">
            ${Number(item.runs || 0)}/${Number(item.wickets || 0)}
          </strong>
        </div>

        <div class="over-balls-grid">
          ${renderBallBoxes(deliveries, overNumber)}
        </div>
      </div>
    `;
  }

  const completedHTML = history
    .map(item => renderOverCard(item, false))
    .join("");

  const currentDeliveries = Array.isArray(state.currentOverSummary)
    ? state.currentOverSummary
    : [];

  const currentOverNumber = Math.floor(state.balls / 6) + 1;

  const hasCurrentOver =
    currentDeliveries.length > 0 ||
    (!state.completed && !!state.currentBowlerId);

  const currentHTML = hasCurrentOver
    ? renderOverCard({
        over: currentOverNumber,
        runs: state.currentOverRuns || 0,
        wickets: state.currentOverWickets || 0,
        bowlerId: state.currentBowlerId,
        deliveries: currentDeliveries
      }, true)
    : "";

  container.innerHTML = `
    <h3>OVER BY OVER · BALL SUMMARY</h3>

    ${completedHTML}

    ${currentHTML}

    ${!completedHTML && !currentHTML
      ? '<p class="empty-state">No ball data yet. Start the first over!</p>'
      : ""}
  `;
}

// ======================================================
// ON-FIELD PLAYER DISPLAY
// ======================================================

function renderOnField() {
  const state = currentInnings();

  if (!state) return;

  const striker = state.strikerId;
  const nonStriker = state.nonStrikerId;
  const bowler = state.currentBowlerId;

  setText(
    "strikerName",
    striker ? playerName(striker) : "Waiting for batter"
  );

  setText(
    "nonStrikerName",
    nonStriker ? playerName(nonStriker) : "Waiting for batter"
  );

  setText(
    "bowlerName",
    bowler ? playerName(bowler) : "Select next over bowler"
  );

  const strikerStats = striker
    ? getBattingStats(state, striker)
    : null;

  const nonStrikerStats = nonStriker
    ? getBattingStats(state, nonStriker)
    : null;

  const bowlerStats = bowler
    ? getBowlingStats(state, bowler)
    : null;

  setText(
    "strikerStats",
    strikerStats
      ? `${strikerStats.runs} runs · ${strikerStats.balls} balls`
      : "—"
  );

  setText(
    "nonStrikerStats",
    nonStrikerStats
      ? `${nonStrikerStats.runs} runs · ${nonStrikerStats.balls} balls`
      : "—"
  );

  setText(
    "bowlerStats",
    bowlerStats
      ? `${formatOvers(bowlerStats.balls)} overs · ${bowlerStats.runs} runs · ${bowlerStats.wickets} wickets`
      : "—"
  );

  renderPlayerSelection();
}

// ======================================================
// BATTING SCORECARD
// ======================================================

function battingRowsHTML(state) {
  const lineup = currentLineup(state.battingTeamId);

  let html = "";

  lineup.forEach(id => {
    const stats = state.battingStats?.[id] || null;

    const runs = Number(stats?.runs || 0);
    const balls = Number(stats?.balls || 0);
    const fours = Number(stats?.fours || 0);
    const sixes = Number(stats?.sixes || 0);

    const strikeRate = balls
      ? (runs / balls * 100).toFixed(1)
      : "0.0";

    const status = !stats
      ? "Did Not Bat"
      : stats.out
        ? (stats.dismissal || "Out")
        : "Not Out";

    html += `
      <tr>
        <td>${escapeHTML(playerName(id))}</td>
        <td>${escapeHTML(status)}</td>
        <td>${runs}</td>
        <td>${balls}</td>
        <td>${fours}</td>
        <td>${sixes}</td>
        <td>${strikeRate}</td>
      </tr>
    `;
  });

  const wides = Number(state.wides || 0);
  const noBalls = Number(state.noBalls || 0);
  const extras = Number(state.extras || 0);

  html += `
    <tr class="scorecard-extras">
      <td colspan="2"><strong>Extras</strong></td>
      <td colspan="5">${extras} (W ${wides}, NB ${noBalls})</td>
    </tr>
  `;

  html += `
    <tr class="scorecard-total">
      <td colspan="2"><strong>Total</strong></td>
      <td colspan="5">
        <strong>
          ${Number(state.score || 0)}/${Number(state.wickets || 0)}
          (${formatOvers(Number(state.balls || 0))} overs)
        </strong>
      </td>
    </tr>
  `;

  return html;
}

// ======================================================
// BOWLING SCORECARD
// ======================================================

function bowlingRowsHTML(state) {
  const lineup = currentLineup(state.bowlingTeamId);

  let html = "";

  lineup.forEach(id => {
    const stats = state.bowlingStats?.[id];

    if (!stats) return;

    const balls = Number(stats.balls || 0);
    const runs = Number(stats.runs || 0);

    const economy = balls
      ? (runs / (balls / 6)).toFixed(2)
      : "0.00";

    html += `
      <tr>
        <td>${escapeHTML(playerName(id))}</td>
        <td>${formatOvers(balls)}</td>
        <td>${runs}</td>
        <td>${Number(stats.wickets || 0)}</td>
        <td>${Number(stats.wides || 0)}</td>
        <td>${Number(stats.noBalls || 0)}</td>
        <td>${economy}</td>
      </tr>
    `;
  });

  return html ||
    '<tr><td colspan="7" class="table-empty">No bowling data yet.</td></tr>';
}

// ======================================================
// ARCHIVED INNINGS SCORECARDS
// ======================================================

function renderArchivedScorecards() {
  const match = getCurrentMatch();

  const currentBody = $("battingScorecard");
  const section = currentBody?.closest(".section-panel");

  if (!section) return;

  let archive = $("inningsHistoryScorecards");

  if (!archive) {
    archive = document.createElement("div");
    archive.id = "inningsHistoryScorecards";

    const heading = section.querySelector(".section-title");

    if (heading) {
      heading.insertAdjacentElement("afterend", archive);
    } else {
      section.prepend(archive);
    }
  }

  const history = match?.inningsHistory || [];

  archive.innerHTML = history.map((innings, index) => {
    const team = getTeam(innings.battingTeamId);

    return `
      <div class="scorecard-block archived-innings">
        <h3>
          Innings ${index + 1} · ${escapeHTML(team?.name || "Team")}
        </h3>

        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th>PLAYER</th>
                <th>STATUS</th>
                <th>R</th>
                <th>B</th>
                <th>4s</th>
                <th>6s</th>
                <th>SR</th>
              </tr>
            </thead>
            <tbody>
              ${battingRowsHTML(innings)}
            </tbody>
          </table>
        </div>

        <div class="table-scroll" style="margin-top:12px">
          <table>
            <thead>
              <tr>
                <th>BOWLER</th>
                <th>O</th>
                <th>R</th>
                <th>W</th>
                <th>WD</th>
                <th>NB</th>
                <th>ECON</th>
              </tr>
            </thead>
            <tbody>
              ${bowlingRowsHTML(innings)}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }).join("");
}

function renderBattingScorecard() {
  const state = currentInnings();
  const container = $("battingScorecard");

  if (!state || !container) return;

  container.innerHTML = battingRowsHTML(state);
}

function renderBowlingScorecard() {
  const state = currentInnings();
  const container = $("bowlingScorecard");

  if (!state || !container) return;

  container.innerHTML = bowlingRowsHTML(state);
}

// ======================================================
// COMMENTARY
// ======================================================

function renderCommentary() {
  const state = currentInnings();
  const container = $("commentary");

  if (!state || !container) return;

  if (!state.events?.length) {
    container.innerHTML =
      '<p class="empty-state">No over summaries yet.</p>';

    return;
  }

  container.innerHTML = state.events.map(event => `
    <div class="commentary-item">
      <span class="commentary-over">${escapeHTML(event.over)}</span>
      <span class="commentary-text">${escapeHTML(event.text)}</span>
    </div>
  `).join("");
}

// ======================================================
// AUTO OVER BUTTON
// ======================================================

function ensureAutoBallButton() {
  const area = document.querySelector(".scoring-area");

  if (!area) return null;

  let button = $("autoBallBtn");

  if (!button) {
    button = document.createElement("button");

    button.type = "button";
    button.id = "autoBallBtn";
    button.className = "btn btn-primary auto-ball-button";
    button.textContent = "SIMULATE OVER";

    const heading = area.querySelector(".scoring-heading");

    if (heading) {
      heading.insertAdjacentElement("afterend", button);
    } else {
      area.prepend(button);
    }

    button.addEventListener("click", playAutomaticOver);
  }

  return button;
}

function renderControls() {
  const state = currentInnings();

  if (!state) return;

  const canPlay =
    canOperateMatch() &&
    !state.completed &&
    !!state.strikerId &&
    !!state.nonStrikerId &&
    !!state.currentBowlerId;

  document.querySelectorAll(
    "[data-score], [data-extra-runs]"
  ).forEach(button => {
    button.hidden = true;
    button.disabled = true;
  });

  const autoButton = ensureAutoBallButton();

  if (autoButton) {
    autoButton.disabled = !canPlay;

    autoButton.textContent = state.completed
      ? "INNINGS COMPLETED"
      : "SIMULATE OVER · AUTO SCORE";
  }

  const undoButton = $("undoBallBtn");

  if (undoButton) {
    undoButton.disabled =
      !canOperateMatch() ||
      !state.undoStack?.length;
  }

  let message;

  if (state.completed) {
    message = "Innings completed.";

  } else if (!state.strikerId || !state.nonStrikerId) {
    message = canControlTeam(state.battingTeamId)
      ? "Wicket! Batting team: select the next batter."
      : "Waiting for batting team to select the next batter.";

  } else if (!state.currentBowlerId) {
    message = canControlTeam(state.bowlingTeamId)
      ? "Over completed. Bowling team: select the next bowler."
      : "Waiting for bowling team to select the next bowler.";

  } else if (!canOperateMatch()) {
    message = "Waiting for a participating team owner to simulate the over.";

  } else {
    message =
      "Ready. Press SIMULATE OVER. Runs and wickets are calculated automatically using player ratings.";
  }

  setText("gameplayMessage", message);
}

// ======================================================
// MATCH RESULT
// ======================================================

function renderResult() {
  const match = getCurrentMatch();

  if (!match || match.status !== "COMPLETED") return;

  $("resultSection")?.classList.remove("hidden");
  $("liveMatchSection")?.classList.add("hidden");
  $("setupSection")?.classList.add("hidden");

  setText("matchResult", "Match Completed");
  setText("resultDetails", match.result || "Match finished.");

  const container = $("finalScorecards");

  if (!container) return;

  container.innerHTML = "";

  const innings = [
    ...(match.inningsHistory || []),
    match.current
  ];

  innings.forEach(item => {
    if (!item) return;

    const team = getTeam(item.battingTeamId);
    const row = document.createElement("div");

    row.className = "result-score";

    row.textContent =
      `${team?.name || "Team"}: ${item.score}/${item.wickets} ` +
      `(${formatOvers(item.balls)} overs)`;

    container.appendChild(row);
  });
}

// ======================================================
// RENDER EVERYTHING
// ======================================================

function renderAll() {
  if (!room || !myTeam) return;

  const match = getCurrentMatch();

  if (!match) {
    toast("Match data is missing. Ask the room host to restart the match setup.");
    return;
  }

  renderSetup();

  if (
    match.status === "LIVE" ||
    match.status === "COMPLETED"
  ) {
    $("setupSection")?.classList.add("hidden");

    if (match.status === "LIVE") {
      $("liveMatchSection")?.classList.remove("hidden");
      $("resultSection")?.classList.add("hidden");
    }

    renderScoreboard();
    renderOnField();
    renderArchivedScorecards();
    renderBattingScorecard();
    renderBowlingScorecard();
    renderCommentary();
    renderControls();
  }

  if (match.status === "COMPLETED") {
    renderResult();
  }
}

// ======================================================
// SCORECARD TABS
// ======================================================

function switchScorecard(tab) {
  const batting = tab === "batting";

  $("battingScorecard")?.classList.toggle(
    "hidden",
    !batting
  );

  $("bowlingScorecard")?.classList.toggle(
    "hidden",
    batting
  );

  document.querySelectorAll("[data-scorecard-tab]").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.scorecardTab === tab
    );
  });
}

// ======================================================
// EVENT BINDING
// ======================================================

function bindEvents() {
  $("saveXIButton")?.addEventListener(
    "click",
    savePlayingXI
  );

  $("createMatchBtn")?.addEventListener(
    "click",
    saveOpponentSelection
  );

  $("autoSelectBtn")?.addEventListener(
    "click",
    autoSelectXI
  );

  $("tossButton")?.addEventListener(
    "click",
    conductToss
  );

  $("chooseBat")?.addEventListener(
    "click",
    () => chooseTossDecision("BAT")
  );

  $("chooseBowl")?.addEventListener(
    "click",
    () => chooseTossDecision("BOWL")
  );

  $("startMatchButton")?.addEventListener(
    "click",
    startMatch
  );

  $("confirmOpeningButton")?.addEventListener(
    "click",
    confirmOpeningPlayers
  );

  $("confirmNextBatterButton")?.addEventListener(
    "click",
    confirmNextBatter
  );

  $("confirmNextBowlerButton")?.addEventListener(
    "click",
    confirmNextBowler
  );

  $("startSecondInningsBtn")?.addEventListener(
    "click",
    startSecondInnings
  );

  $("opponentSelect")?.addEventListener(
    "change",
    renderSetup
  );

  ensureAutoBallButton();

  $("undoBallBtn")?.addEventListener(
    "click",
    undoLastBall
  );

  document.querySelectorAll("[data-scorecard-tab]").forEach(button => {
    button.addEventListener("click", () => {
      switchScorecard(button.dataset.scorecardTab);
    });
  });
}

// ======================================================
// START APPLICATION
// ======================================================

document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  initialize();
});

window.addEventListener("beforeunload", () => {
  if (unsubscribe) {
    unsubscribe();
  }
});