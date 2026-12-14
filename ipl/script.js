
"use strict";

// ======================================================
// ADICHU THOOKU SAAMI
// CRICKET AUCTION - FIREBASE MULTIPLAYER
// ======================================================

// FIREBASE CONFIGURATION
const firebaseConfig = {
  apiKey: "AIzaSyANUlhUxXo3LEJCaHwTa7F8hRdbuUiVtdM",
  authDomain: "adichu-thooku-saami.firebaseapp.com",
  projectId: "adichu-thooku-saami",
  storageBucket: "adichu-thooku-saami.firebasestorage.app",
  messagingSenderId: "235604258156",
  appId: "1:235604258156:web:eeda3431ff6951ae801749",
  measurementId: "G-RHGSXHJ4BR"
};

// FIREBASE INITIALIZATION
if (typeof firebase === "undefined") {
  throw new Error("Firebase SDK not loaded. Check index.html.");
}

if (!firebase.apps.length) {
  firebase.initializeApp(firebaseConfig);
}

const auth = firebase.auth();
const db = firebase.firestore();

console.log("Firebase Project:", firebase.app().options.projectId);
console.log("Firebase API Key:", firebase.app().options.apiKey);
console.log("Firebase App ID:", firebase.app().options.appId);

// ======================================================
// SETTINGS
// ======================================================

const STARTING_PURSE = 120;
const OPENING_BID = 2;
const BID_INCREMENT = 0.25;
const AUCTION_SECONDS = 20;

const MAX_TEAMS = 10;
const MAX_SQUAD = 25;
const MAX_OVERSEAS = 8;

const TEAM_NAMES = [
  "Chennai Super Kings",
  "Mumbai Indians",
  "Royal Challengers Bengaluru",
  "Kolkata Knight Riders",
  "Rajasthan Royals",
  "Sunrisers Hyderabad",
  "Delhi Capitals",
  "Punjab Kings",
  "Lucknow Super Giants",
  "Gujarat Titans"
];

const TEAM_COLORS = [
  "#F5C400",
  "#1685CE",
  "#D92D35",
  "#7045A5",
  "#E879A0",
  "#F47721",
  "#168BCB",
  "#C62835",
  "#168C61",
  "#1687A7"
];

// ======================================================
// GLOBAL STATE
// ======================================================

let currentUser = null;
let currentRoom = null;
let currentRoomId = null;
let currentTeamId = null;

let isHost = false;
let selectedMode = "SOLO";

let players = [];

let roomUnsubscribe = null;
let hostLoopTimer = null;
let displayTimer = null;

let initializationComplete = false;
let aiBusy = false;
let isSettling = false;
let isStartingAuction = false;
let isStartingMatch = false;

let lastAIPlayerId = null;
let lastAIActionAt = 0;

// ======================================================
// DOM HELPERS
// ======================================================

const $ = id => document.getElementById(id);

function safeText(id, value) {
  const element = $(id);
  if (element) element.textContent = value;
}

function toast(message) {
  const element = $("toast");

  if (!element) {
    console.log(message);
    return;
  }

  element.textContent = message;
  element.classList.add("show");

  clearTimeout(toast.timeout);

  toast.timeout = setTimeout(() => {
    element.classList.remove("show");
  }, 3200);
}

function setConnection(message, connected = false) {
  safeText("connectionStatus", message);

  const dot = document.querySelector(".connection-dot");

  if (dot) {
    dot.style.background = connected ? "#16a36b" : "#d5a83e";
  }
}

function money(value) {
  return "₹" + Number(value || 0).toFixed(2) + " Cr";
}

function randomNumber(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function shuffle(items) {
  const array = [...items];

  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }

  return array;
}

function cleanName(value, fallback) {
  return String(value || "").trim().slice(0, 24) || fallback;
}

function getHumanLimit(mode) {
  if (mode === "SOLO") return 1;
  if (mode === "1V1") return 2;
  return 10;
}

function getRoomRef() {
  return currentRoomId
    ? db.collection("rooms").doc(currentRoomId)
    : null;
}

function getSquad(team) {
  return Array.isArray(team?.squad) ? team.squad : [];
}

function teamPurse(team) {
  return Number(team?.purse ?? STARTING_PURSE);
}

function teamSpent(team) {
  return Number(team?.spent || 0);
}

function getPlayer(playerId) {
  return players.find(
    player => String(player.Player_ID) === String(playerId)
  ) || null;
}

function getCurrentPlayer(room = currentRoom) {
  return room?.currentPlayerId
    ? getPlayer(room.currentPlayerId)
    : null;
}

function isOverseas(player) {
  return String(player?.Category || "").toLowerCase() === "overseas";
}

function overseasCount(team) {
  return getSquad(team).filter(item => {
    const player = getPlayer(item.playerId);
    return player && isOverseas(player);
  }).length;
}

function getMyTeam(room = currentRoom) {
  if (!room || !currentUser || !Array.isArray(room.teams)) {
    return null;
  }

  return room.teams.find(
    team => team.ownerId === currentUser.uid
  ) || null;
}

function getHumanTeams(room = currentRoom) {
  return room && Array.isArray(room.teams)
    ? room.teams.filter(team => team.ownerType === "HUMAN")
    : [];
}

// ======================================================
// MATCH READINESS
// ======================================================

function getMatchReadiness(room = currentRoom) {
  if (!room || !Array.isArray(room.teams)) {
    return {
      ready: false,
      missing: []
    };
  }

  const participatingTeams = room.teams.filter(team =>
    team.ownerType === "HUMAN" || team.ownerType === "AI"
  );

  const missing = participatingTeams.filter(team =>
    getSquad(team).length < 11
  );

  return {
    ready: participatingTeams.length > 0 && missing.length === 0,
    missing
  };
}

function setScreen(screen) {
  const home = $("homeScreen");
  const game = $("gameScreen");

  if (home) home.classList.toggle("hidden", screen !== "home");
  if (game) game.classList.toggle("hidden", screen !== "game");
}

// ======================================================
// TEAM DATA
// ======================================================

function makeTeams() {
  return TEAM_NAMES.map((name, index) => ({
    id: "team_" + (index + 1),
    name,
    color: TEAM_COLORS[index],
    ownerType: "EMPTY",
    ownerId: null,
    ownerName: null,
    purse: STARTING_PURSE,
    spent: 0,
    squad: []
  }));
}

function populateTeamSelects() {
  ["createTeamSelect", "joinTeamSelect"].forEach(id => {
    const select = $(id);
    if (!select) return;

    select.innerHTML = "";

    TEAM_NAMES.forEach((name, index) => {
      const option = document.createElement("option");
      option.value = "team_" + (index + 1);
      option.textContent = name;
      select.appendChild(option);
    });
  });

  updateSelectedFranchise();
}

function updateSelectedFranchise() {
  const select = $("createTeamSelect");
  const label = $("selectedFranchiseName");

  if (!select || !label) return;

  const index = Number(select.value.replace("team_", "")) - 1;

  label.textContent = TEAM_NAMES[index] || "Select a franchise";

  const dot = document.querySelector(".preview-color");

  if (dot) {
    dot.style.background = TEAM_COLORS[index] || "#F5C400";
  }
}

function renderFranchiseDirectory() {
  const grid = $("franchiseGrid");
  if (!grid) return;

  grid.innerHTML = "";

  TEAM_NAMES.forEach((name, index) => {
    const card = document.createElement("div");
    card.className = "franchise-card";

    const top = document.createElement("div");
    top.className = "franchise-top";

    const color = document.createElement("span");
    color.className = "franchise-color";
    color.style.background = TEAM_COLORS[index];

    const number = document.createElement("span");
    number.className = "franchise-index";
    number.textContent = "FRANCHISE " + (index + 1);

    const title = document.createElement("strong");
    title.textContent = name;

    top.append(color, number);
    card.append(top, title);
    grid.appendChild(card);
  });
}

// ======================================================
// MODE
// ======================================================

function selectMode(mode) {
  if (!["SOLO", "1V1", "LEAGUE"].includes(mode)) return;

  selectedMode = mode;

  document.querySelectorAll("[data-mode]").forEach(button => {
    button.classList.toggle("active", button.dataset.mode === mode);
  });

  const joinPanel = $("joinPanel");

  if (joinPanel) {
    joinPanel.classList.toggle("hidden", mode === "SOLO");
  }
}

// ======================================================
// AUTHENTICATION
// ======================================================

async function initializeAuthentication() {
  setConnection("Connecting to Firebase...");

  if (auth.currentUser) {
    currentUser = auth.currentUser;
    setConnection("Firebase connected", true);
    return currentUser;
  }

  const result = await auth.signInAnonymously();

  currentUser = result.user;

  if (!currentUser) {
    throw new Error("Authentication failed.");
  }

  setConnection("Firebase connected", true);

  return currentUser;
}

// ======================================================
// CSV PARSER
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
    } else if ((char === "\n" || char === "\r") && !quoted) {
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
    throw new Error("players.csv could not be loaded.");
  }

  const rows = parseCSV(
    (await response.text()).replace(/^\uFEFF/, "")
  );

  if (rows.length < 2) {
    throw new Error("Player database is empty.");
  }

  const headers = rows[0].map(header => header.trim());

  const required = [
    "Player_ID",
    "Player_Name",
    "Country",
    "Category",
    "Role",
    "Overall_Rating"
  ];

  const missing = required.filter(header => !headers.includes(header));

  if (missing.length) {
    throw new Error("Missing CSV columns: " + missing.join(", "));
  }

  players = rows.slice(1).map(row => {
    const player = {};

    headers.forEach((header, index) => {
      player[header] = row[index] || "";
    });

    return player;
  }).filter(player => player.Player_ID && player.Player_Name);

  if (!players.length) {
    throw new Error("No valid players found.");
  }

  console.log("Players loaded:", players.length);
}

// ======================================================
// INITIALIZE
// ======================================================

async function initializeAppPage() {
  const createButton = $("createRoomBtn");
  const joinButton = $("joinRoomBtn");

  if (createButton) createButton.disabled = true;
  if (joinButton) joinButton.disabled = true;

  populateTeamSelects();
  renderFranchiseDirectory();
  selectMode("SOLO");

  try {
    await initializeAuthentication();
    await loadPlayers();

    initializationComplete = true;

    if (createButton) createButton.disabled = false;
    if (joinButton) joinButton.disabled = false;

    setConnection("Firebase connected", true);
    toast("Auction system ready.");

  } catch (error) {
    console.error("INITIALIZATION ERROR:", error);
    setConnection("Connection failed");
    toast(error.message);
  }
}

// ======================================================
// CREATE ROOM
// ======================================================

async function createRoom() {
  if (!initializationComplete || !currentUser) {
    return toast("Firebase is not connected.");
  }

  const button = $("createRoomBtn");
  if (button) button.disabled = true;

  try {
    const managerName = cleanName($("hostName")?.value, "Host Manager");
    const teamId = $("createTeamSelect")?.value;

    const teams = makeTeams();
    const chosenTeam = teams.find(team => team.id === teamId);

    if (!chosenTeam) throw new Error("Select a franchise.");

    chosenTeam.ownerType = "HUMAN";
    chosenTeam.ownerId = currentUser.uid;
    chosenTeam.ownerName = managerName;

    const roomCode = Math.random()
      .toString(36)
      .slice(2, 8)
      .toUpperCase();

    const roomData = {
      roomCode,
      mode: selectedMode,
      status: "WAITING",
      hostId: currentUser.uid,
      hostName: managerName,

      teams,

      playerPool: players.map(player => player.Player_ID),
      soldPlayers: [],

      currentPlayerId: null,
      currentBid: OPENING_BID,
      currentBidTeamId: null,
      currentBidderName: null,
      auctionEndsAt: null,

      bidHistory: [],

      activity: [{
        message: managerName + " created the room.",
        amount: "",
        time: Date.now()
      }],

      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    };

    const doc = await db.collection("rooms").add(roomData);

    currentRoomId = doc.id;
    currentTeamId = teamId;
    isHost = true;

    await enterRoom(doc.id);

    toast("Room created: " + roomCode);

  } catch (error) {
    console.error("CREATE ERROR:", error);
    toast("Create failed: " + error.message);

  } finally {
    if (button && !currentRoom) button.disabled = false;
  }
}

// ======================================================
// JOIN ROOM
// ======================================================

async function joinRoom() {
  if (!initializationComplete || !currentUser) {
    return toast("Firebase is not connected.");
  }

  if (selectedMode === "SOLO") {
    return toast("Choose 1V1 or League.");
  }

  const code = $("roomCodeInput")?.value.trim().toUpperCase();
  const teamId = $("joinTeamSelect")?.value;
  const managerName = cleanName($("joinName")?.value, "Manager");

  if (!code) return toast("Enter room code.");

  const button = $("joinRoomBtn");
  if (button) button.disabled = true;

  try {
    const result = await db.collection("rooms")
      .where("roomCode", "==", code)
      .limit(1)
      .get();

    if (result.empty) throw new Error("Room not found.");

    const doc = result.docs[0];
    const ref = doc.ref;

    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) throw new Error("Room not found.");

      const room = snapshot.data();

      if (room.status !== "WAITING") {
        throw new Error("Auction has already started.");
      }

      if (room.mode !== selectedMode) {
        throw new Error("Room mode does not match. Select " + room.mode + ".");
      }

      const existing = room.teams.find(
        team => team.ownerId === currentUser.uid
      );

      if (existing) {
        currentTeamId = existing.id;
        currentRoomId = doc.id;
        isHost = room.hostId === currentUser.uid;
        return;
      }

      const humans = room.teams.filter(
        team => team.ownerType === "HUMAN"
      );

      if (humans.length >= getHumanLimit(room.mode)) {
        throw new Error("Room is full.");
      }

      const selectedTeam = room.teams.find(
        team => team.id === teamId
      );

      if (!selectedTeam || selectedTeam.ownerType !== "EMPTY") {
        throw new Error("Franchise already selected.");
      }

      const updatedTeams = room.teams.map(team => {
        if (team.id !== teamId) return team;

        return {
          ...team,
          ownerType: "HUMAN",
          ownerId: currentUser.uid,
          ownerName: managerName
        };
      });

      transaction.update(ref, {
        teams: updatedTeams,
        activity: [{
          message: managerName + " joined the room.",
          amount: "",
          time: Date.now()
        }, ...(room.activity || [])].slice(0, 35)
      });

      currentTeamId = teamId;
      currentRoomId = doc.id;
      isHost = false;
    });

    await enterRoom(doc.id);
    toast("Joined successfully!");

  } catch (error) {
    console.error("JOIN ERROR:", error);
    toast(error.message);

  } finally {
    if (button) button.disabled = false;
  }
}

// ======================================================
// ENTER ROOM
// ======================================================

async function enterRoom(roomId) {
  if (roomUnsubscribe) roomUnsubscribe();

  if (hostLoopTimer) {
    clearInterval(hostLoopTimer);
    hostLoopTimer = null;
  }

  currentRoomId = roomId;

  roomUnsubscribe = db.collection("rooms").doc(roomId)
    .onSnapshot(snapshot => {
      if (!snapshot.exists) {
        toast("Room not found.");
        leaveRoom();
        return;
      }

      currentRoom = {
        id: snapshot.id,
        ...snapshot.data()
      };

      isHost = currentRoom.hostId === currentUser.uid;

      if (
        ["MATCH_SETUP", "MATCH_LIVE", "MATCH_COMPLETED"].includes(
          currentRoom.status
        )
      ) {
        const target =
          "match.html?roomId=" + encodeURIComponent(currentRoomId);

        if (!window.location.pathname.endsWith("/match.html")) {
          window.location.href = target;
        }

        return;
      }

      const myTeam = getMyTeam();

      if (myTeam) currentTeamId = myTeam.id;

      setScreen("game");
      renderEverything();
      startHostLoop();

    }, error => {
      console.error("ROOM LISTENER:", error);
      toast("Live connection error: " + error.message);
    });
}

// ======================================================
// START AUCTION
// ======================================================

async function startAuction() {
  if (isStartingAuction) return;

  if (!currentRoom || !currentUser) {
    return toast("Room is not loaded. Please wait.");
  }

  if (currentRoom.hostId !== currentUser.uid) {
    return toast("Only host can start.");
  }

  const button = $("startAuctionBtn");

  isStartingAuction = true;
  if (button) button.disabled = true;

  const ref = getRoomRef();

  try {
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) throw new Error("Room not found.");

      const room = snapshot.data();

      if (room.hostId !== currentUser.uid) {
        throw new Error("Only host can start.");
      }

      if (room.status !== "WAITING") {
        throw new Error("Auction already started.");
      }

      const humanCount = room.teams.filter(
        team => team.ownerType === "HUMAN"
      ).length;

      if (room.mode === "SOLO" && humanCount !== 1) {
        throw new Error("Solo needs one human manager.");
      }

      if (room.mode === "1V1" && humanCount !== 2) {
        throw new Error("1V1 needs exactly two human managers.");
      }

      if (room.mode === "LEAGUE" && humanCount < 1) {
        throw new Error("At least one manager is needed.");
      }

      const updatedTeams = room.teams.map(team => {
        if (team.ownerType !== "EMPTY") return team;

        if (room.mode === "SOLO") {
          return {
            ...team,
            ownerType: "AI",
            ownerId: "AI_" + team.id,
            ownerName: "AI Manager"
          };
        }

        return team;
      });

      const pool = shuffle(room.playerPool || []);

      if (!pool.length) throw new Error("Player pool is empty.");

      const firstPlayer = pool.shift();

      transaction.update(ref, {
        teams: updatedTeams,
        playerPool: pool,

        currentPlayerId: firstPlayer,
        currentBid: OPENING_BID,
        currentBidTeamId: null,
        currentBidderName: null,
        auctionEndsAt: Date.now() + AUCTION_SECONDS * 1000,

        bidHistory: [],
        status: "LIVE",

        activity: [{
          message: "Auction started: " + room.mode,
          amount: "",
          time: Date.now()
        }, ...(room.activity || [])].slice(0, 35)
      });
    });

    toast("Auction started!");

  } catch (error) {
    console.error("START ERROR:", error);
    toast(error.message);

  } finally {
    isStartingAuction = false;

    if (button && currentRoom) {
      button.disabled = !(
        currentRoom.hostId === currentUser.uid &&
        currentRoom.status === "WAITING"
      );
    }
  }
}

// ======================================================
// START MATCH MODULE
// ======================================================

async function startMatchModule() {
  if (isStartingMatch) return;

  if (!currentRoom || !currentUser) {
    return toast("Room is not loaded.");
  }

  if (currentRoom.hostId !== currentUser.uid) {
    return toast("Only host can start the match.");
  }

  const readiness = getMatchReadiness(currentRoom);

  if (!readiness.ready) {
    return toast("All participating teams need 11 players.");
  }

  if (!["LIVE", "COMPLETED"].includes(currentRoom.status)) {
    return toast("Auction has not started.");
  }

  const button = $("startGameBtn");

  isStartingMatch = true;
  if (button) button.disabled = true;

  try {
    const ref = getRoomRef();

    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) {
        throw new Error("Room not found.");
      }

      const room = snapshot.data();

      if (room.hostId !== currentUser.uid) {
        throw new Error("Only host can start the match.");
      }

      if (!["LIVE", "COMPLETED"].includes(room.status)) {
        throw new Error("Auction has not started.");
      }

      const participatingTeams = (room.teams || []).filter(team =>
        team.ownerType === "HUMAN" || team.ownerType === "AI"
      );

      const allTeamsReady =
        participatingTeams.length > 0 &&
        participatingTeams.every(team =>
          Array.isArray(team.squad) && team.squad.length >= 11
        );

      if (!allTeamsReady) {
        throw new Error("All participating teams need 11 players.");
      }

      transaction.update(ref, {
        status: "MATCH_SETUP",

        matchState: {
          status: "SETUP",
          createdAt: Date.now(),
          lineups: {},
          battingTeamId: null,
          bowlingTeamId: null,
          tossWinnerId: null,
          innings: 1,
          score: 0,
          wickets: 0,
          balls: 0,
          events: []
        },

        activity: [{
          message: "Host started the match module.",
          amount: "",
          time: Date.now()
        }, ...(room.activity || [])].slice(0, 35)
      });
    });

    window.location.href =
      "match.html?roomId=" + encodeURIComponent(currentRoomId);

  } catch (error) {
    console.error("MATCH START ERROR:", error);
    toast(error.message);

    isStartingMatch = false;

    if (button) button.disabled = false;
  }
}

// ======================================================
// BID HELPERS
// ======================================================

function getNextBid(room) {
  if (!room.currentBidTeamId) return OPENING_BID;

  return Number(
    (Number(room.currentBid || OPENING_BID) + BID_INCREMENT).toFixed(2)
  );
}

function canTeamBuy(team, player, amount) {
  if (!team || !player) return false;

  if (getSquad(team).length >= MAX_SQUAD) return false;
  if (teamPurse(team) < amount) return false;

  if (isOverseas(player) && overseasCount(team) >= MAX_OVERSEAS) {
    return false;
  }

  return true;
}

// ======================================================
// BID HISTORY
// ======================================================

function createBidHistoryEntry(team, player, amount, type = "HUMAN") {
  return {
    playerId: player.Player_ID,
    playerName: player.Player_Name,
    teamId: team.id,
    teamName: team.name,
    bidderName: team.ownerName || team.name,
    amount: Number(amount),
    type,
    time: Date.now()
  };
}

// ======================================================
// HUMAN BID
// ======================================================

async function placeBid() {
  if (!currentRoom || currentRoom.status !== "LIVE") {
    return toast("Auction is not live.");
  }

  const ref = getRoomRef();

  try {
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) throw new Error("Room not found.");

      const room = snapshot.data();

      if (room.status !== "LIVE") throw new Error("Auction is not live.");

      const team = room.teams.find(
        item => item.ownerId === currentUser.uid &&
                item.ownerType === "HUMAN"
      );

      if (!team) throw new Error("Your team was not found.");

      const player = getPlayer(room.currentPlayerId);

      if (!player) throw new Error("Player not found.");

      if (room.currentBidTeamId === team.id) {
        throw new Error("Your team already has the highest bid.");
      }

      const amount = getNextBid(room);

      if (!canTeamBuy(team, player, amount)) {
        throw new Error("Insufficient purse or squad limit reached.");
      }

      const entry = createBidHistoryEntry(
        team,
        player,
        amount,
        "HUMAN"
      );

      transaction.update(ref, {
        currentBid: amount,
        currentBidTeamId: team.id,
        currentBidderName: team.name,

        auctionEndsAt: Date.now() + AUCTION_SECONDS * 1000,

        bidHistory: [
          ...(room.bidHistory || []),
          entry
        ].slice(-100),

        activity: [{
          message: team.name + " placed a bid.",
          amount: money(amount),
          time: Date.now()
        }, ...(room.activity || [])].slice(0, 35)
      });
    });

  } catch (error) {
    console.error("BID ERROR:", error);
    toast(error.message);
  }
}

// ======================================================
// AI BIDDING - SOLO ONLY
// ======================================================

function aiBidChance(team, player, amount) {
  if (!canTeamBuy(team, player, amount)) return false;

  const rating = Number(player.Overall_Rating || 50);
  const purseRatio = teamPurse(team) / STARTING_PURSE;

  const chance = Math.min(
    0.72,
    0.10 + rating / 200 + purseRatio * 0.18
  );

  return Math.random() < chance;
}

async function runAIBidding() {
  if (!currentRoom || currentRoom.mode !== "SOLO") return;
  if (!isHost || aiBusy || currentRoom.status !== "LIVE") return;

  const player = getCurrentPlayer();
  if (!player) return;

  const now = Date.now();

  if (
    lastAIPlayerId === player.Player_ID &&
    now - lastAIActionAt < 2500
  ) {
    return;
  }

  lastAIPlayerId = player.Player_ID;
  lastAIActionAt = now;

  const ref = getRoomRef();

  aiBusy = true;

  try {
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) return;

      const room = snapshot.data();

      if (
        room.status !== "LIVE" ||
        room.mode !== "SOLO" ||
        String(room.currentPlayerId) !== String(player.Player_ID)
      ) {
        return;
      }

      const currentPlayer = getPlayer(room.currentPlayerId);
      if (!currentPlayer) return;

      const amount = getNextBid(room);

      const candidates = room.teams.filter(team => {
        if (team.ownerType !== "AI") return false;
        if (team.id === room.currentBidTeamId) return false;

        return aiBidChance(team, currentPlayer, amount);
      });

      if (!candidates.length) return;

      const team = candidates[randomNumber(0, candidates.length - 1)];

      const entry = createBidHistoryEntry(
        team,
        currentPlayer,
        amount,
        "AI"
      );

      transaction.update(ref, {
        currentBid: amount,
        currentBidTeamId: team.id,
        currentBidderName: team.name,

        auctionEndsAt: Date.now() + AUCTION_SECONDS * 1000,

        bidHistory: [
          ...(room.bidHistory || []),
          entry
        ].slice(-100),

        activity: [{
          message: team.name + " placed an AI bid.",
          amount: money(amount),
          time: Date.now()
        }, ...(room.activity || [])].slice(0, 35)
      });
    });

  } catch (error) {
    console.error("AI BID ERROR:", error);

  } finally {
    aiBusy = false;
  }
}

// ======================================================
// SETTLE PLAYER
// ======================================================

async function settleCurrentPlayer() {
  if (!isHost || !currentRoom || isSettling) return;
  if (currentRoom.status !== "LIVE") return;

  isSettling = true;

  const ref = getRoomRef();

  try {
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) throw new Error("Room not found.");

      const room = snapshot.data();

      if (room.status !== "LIVE") return;

      const player = getPlayer(room.currentPlayerId);

      if (!player) throw new Error("Current player not found.");

      let teams = [...room.teams];
      const soldPlayers = [...(room.soldPlayers || [])];
      const activity = [...(room.activity || [])];

      const winner = room.teams.find(
        team => team.id === room.currentBidTeamId
      );

      if (winner) {
        const amount = Number(room.currentBid || OPENING_BID);

        if (!canTeamBuy(winner, player, amount)) {
          throw new Error("Winning team does not meet squad limits.");
        }

        teams = teams.map(team => {
          if (team.id !== winner.id) return team;

          return {
            ...team,
            purse: Number((teamPurse(team) - amount).toFixed(2)),
            spent: Number((teamSpent(team) + amount).toFixed(2)),
            squad: [
              ...getSquad(team),
              {
                playerId: player.Player_ID,
                price: amount
              }
            ]
          };
        });

        activity.unshift({
          message: player.Player_Name + " sold to " + winner.name,
          amount: money(amount),
          time: Date.now()
        });

      } else {
        activity.unshift({
          message: player.Player_Name + " went unsold.",
          amount: "",
          time: Date.now()
        });
      }

      soldPlayers.push(player.Player_ID);

      const pool = [...(room.playerPool || [])];
      const nextPlayerId = pool.shift() || null;

      const updates = {
        teams,
        soldPlayers,
        playerPool: pool,
        activity: activity.slice(0, 35)
      };

      if (nextPlayerId) {
        updates.currentPlayerId = nextPlayerId;
        updates.currentBid = OPENING_BID;
        updates.currentBidTeamId = null;
        updates.currentBidderName = null;
        updates.auctionEndsAt = Date.now() + AUCTION_SECONDS * 1000;

      } else {
        updates.currentPlayerId = null;
        updates.currentBid = 0;
        updates.currentBidTeamId = null;
        updates.currentBidderName = null;
        updates.auctionEndsAt = null;
        updates.status = "COMPLETED";
      }

      transaction.update(ref, updates);
    });

  } catch (error) {
    console.error("SETTLEMENT ERROR:", error);
    toast(error.message);

  } finally {
    isSettling = false;
  }
}

// ======================================================
// HOST LOOP
// ======================================================

function startHostLoop() {
  if (!isHost || hostLoopTimer) return;

  hostLoopTimer = setInterval(async () => {
    if (!currentRoom || currentRoom.status !== "LIVE") return;

    const endTime = Number(currentRoom.auctionEndsAt || 0);

    if (endTime && Date.now() >= endTime) {
      await settleCurrentPlayer();
      return;
    }

    if (currentRoom.mode === "SOLO") {
      await runAIBidding();
    }

  }, 1000);
}

async function closeCurrentLot() {
  if (!isHost) return toast("Only host can close the lot.");
  await settleCurrentPlayer();
}

// ======================================================
// ROOM HEADER
// ======================================================

function renderRoomHeader() {
  safeText("gameRoomTitle", "ADICHU THOOKU SAAMI");
  safeText("displayRoomCode", currentRoom.roomCode || "------");
  safeText("displayMode", currentRoom.mode || "SOLO");
  safeText("auctionStatus", currentRoom.status || "WAITING");
}

// ======================================================
// PARTICIPANTS
// ======================================================

function renderParticipants() {
  const list = $("participantList");
  if (!list) return;

  list.innerHTML = "";

  const humans = getHumanTeams();

  safeText(
    "participantCount",
    humans.length + " / " + getHumanLimit(currentRoom.mode)
  );

  humans.forEach(team => {
    const chip = document.createElement("div");
    chip.className = "participant-chip";

    const dot = document.createElement("span");
    dot.style.background = team.color;

    const name = document.createElement("span");
    name.textContent = team.ownerName || "Manager";

    const franchise = document.createElement("span");
    franchise.textContent = " · " + team.name;

    chip.append(dot, name, franchise);
    list.appendChild(chip);
  });

  if (!humans.length) {
    const empty = document.createElement("p");
    empty.textContent = "Waiting for managers.";
    list.appendChild(empty);
  }
}

// ======================================================
// PLAYER PANEL
// ======================================================

function renderCurrentPlayer() {
  const player = getCurrentPlayer();

  if (!player) {
    safeText(
      "playerName",
      currentRoom.status === "COMPLETED"
        ? "Auction Completed"
        : "Waiting for auction"
    );

    safeText("playerDetails", "No active player");
    safeText("currentPlayerCategory", "AUCTION");
    safeText("playerCountry", "—");
    safeText("playerRole", "—");
    safeText("playerRating", "—");
    safeText("currentBid", "—");
    safeText("highestBidder", "—");
    safeText("timer", "—");
    safeText("nextBidAmount", "—");

    safeText(
      "auctionMessage",
      currentRoom.status === "COMPLETED"
        ? "All players have been processed."
        : "Waiting for the host."
    );

    return;
  }

  safeText("playerName", player.Player_Name);
  safeText("playerDetails", player.Country + " · " + player.Role);
  safeText("currentPlayerCategory", player.Category);
  safeText("playerCountry", player.Country);
  safeText("playerRole", player.Role);
  safeText("playerRating", player.Overall_Rating);

  safeText("currentBid", money(currentRoom.currentBid));
  safeText("highestBidder", currentRoom.currentBidderName || "No bids yet");
  safeText("nextBidAmount", money(getNextBid(currentRoom)));

  const remaining = Math.max(
    0,
    Math.ceil(
      (Number(currentRoom.auctionEndsAt || 0) - Date.now()) / 1000
    )
  );

  safeText("timer", String(remaining));

  safeText(
    "playerNumber",
    "PLAYER " + String((currentRoom.soldPlayers || []).length + 1).padStart(2, "0")
  );

  safeText(
    "auctionMessage",
    currentRoom.status === "LIVE"
      ? "Live bidding is open."
      : "Waiting for auction start."
  );
}

// ======================================================
// TEAM CARDS
// ======================================================

function renderTeams() {
  const grid = $("teamsGrid");
  if (!grid) return;

  grid.innerHTML = "";

  currentRoom.teams.forEach(team => {
    const card = document.createElement("div");
    card.className = "team-card";
    card.style.borderTopColor = team.color;

    const title = document.createElement("h3");
    title.textContent = team.name;

    const owner = document.createElement("p");
    owner.textContent =
      team.ownerType === "HUMAN"
        ? team.ownerName || "Human Manager"
        : team.ownerType === "AI"
          ? "AI Manager"
          : "Not participating";

    const purse = document.createElement("p");
    purse.textContent = "Purse: " + money(teamPurse(team));

    const squad = document.createElement("p");
    squad.textContent =
      "Squad: " + getSquad(team).length + " / " + MAX_SQUAD;

    card.append(title, owner, purse, squad);
    grid.appendChild(card);
  });
}

// ======================================================
// MY SQUAD
// ======================================================

function renderMySquad() {
  const list = $("squadList");
  if (!list) return;

  list.innerHTML = "";

  const team = getMyTeam();

  if (!team) {
    safeText("myTeamName", "No franchise");
    safeText("myTeamPurse", "—");
    safeText("mySquadCount", "0 / 25");
    return;
  }

  const squad = getSquad(team);

  safeText("myTeamName", team.name);
  safeText("myTeamPurse", money(teamPurse(team)) + " remaining");
  safeText("mySquadCount", squad.length + " / 25");

  if (!squad.length) {
    const empty = document.createElement("p");
    empty.textContent = "No players purchased yet.";
    list.appendChild(empty);
    return;
  }

  squad.forEach(item => {
    const player = getPlayer(item.playerId);
    if (!player) return;

    const row = document.createElement("div");
    row.className = "squad-player";

    const name = document.createElement("strong");
    name.textContent = player.Player_Name;

    const details = document.createElement("span");
    details.textContent = player.Role + " · " + money(item.price);

    row.append(name, details);
    list.appendChild(row);
  });
}

// ======================================================
// BID HISTORY
// ======================================================

function renderBidHistory() {
  const list = $("activityList");
  if (!list) return;

  list.innerHTML = "";

  const history = currentRoom.bidHistory || [];

  if (!history.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No bids yet. Be the first to bid!";
    list.appendChild(empty);
    return;
  }

  history.slice().reverse().forEach(item => {
    const row = document.createElement("div");
    row.className = "activity-item";

    const details = document.createElement("div");

    const message = document.createElement("strong");
    message.textContent =
      item.teamName + " bid for " + item.playerName;

    const time = document.createElement("small");
    time.textContent = new Date(item.time).toLocaleTimeString();

    details.append(message, time);

    const amount = document.createElement("strong");
    amount.className = "activity-amount";
    amount.textContent = money(item.amount);

    row.append(details, amount);
    list.appendChild(row);
  });
}

// ======================================================
// ACTIVITY FEED
// ======================================================

function renderActivity() {
  renderBidHistory();
}

// ======================================================
// RESULTS
// ======================================================

function renderResults() {
  const panel = $("resultsPanel");
  const container = $("resultsContainer");

  if (!panel || !container) return;

  panel.classList.toggle(
    "hidden",
    currentRoom.status !== "COMPLETED"
  );

  if (currentRoom.status !== "COMPLETED") return;

  container.innerHTML = "";

  currentRoom.teams.forEach(team => {
    if (team.ownerType === "EMPTY") return;

    const row = document.createElement("div");
    row.className = "result-row";

    const name = document.createElement("strong");
    name.textContent = team.name;

    const summary = document.createElement("span");
    summary.textContent =
      getSquad(team).length + " players · " +
      money(teamSpent(team)) + " spent";

    row.append(name, summary);
    container.appendChild(row);
  });
}

// ======================================================
// CONTROLS
// ======================================================

function renderControls() {
  if (!currentRoom || !currentUser) return;

  const start = $("startAuctionBtn");
  const close = $("nextPlayerBtn");
  const bid = $("bidBtn");
  const hostPanel = $("hostControls");

  isHost = currentRoom.hostId === currentUser.uid;

  const myTeam = getMyTeam();
  const status = String(currentRoom.status || "").toUpperCase();

  const waiting = status === "WAITING";
  const live = status === "LIVE";
  const completed = status === "COMPLETED";

  if (hostPanel) {
    hostPanel.classList.toggle("hidden", !isHost);
  }

  safeText("hostRoleLabel", isHost ? "ROOM HOST" : "TEAM MANAGER");

  // START AUCTION - ORIGINAL LOGIC
  if (start) {
    const canStart = isHost && waiting && !isStartingAuction;

    start.disabled = !canStart;
    start.classList.toggle("hidden", !isHost || !waiting);
    start.style.pointerEvents = canStart ? "auto" : "none";
    start.style.opacity = canStart ? "1" : "0.5";
  }

  // CLOSE LOT - ORIGINAL LOGIC
  if (close) {
    const canClose = isHost && live;

    close.disabled = !canClose;
    close.classList.toggle("hidden", !isHost || !live);
  }

  // BID BUTTON - ORIGINAL LOGIC UNCHANGED
  if (bid) {
    bid.disabled =
      !live ||
      !myTeam ||
      myTeam.ownerType !== "HUMAN" ||
      currentRoom.currentBidTeamId === myTeam.id;
  }

  // START MATCH BUTTON
  let startGameBtn = $("startGameBtn");

  if (!startGameBtn && hostPanel) {
    startGameBtn = document.createElement("button");

    startGameBtn.id = "startGameBtn";
    startGameBtn.type = "button";
    startGameBtn.textContent = "START MATCH";
    startGameBtn.className = "primary-button";

    hostPanel.appendChild(startGameBtn);
    startGameBtn.addEventListener("click", startMatchModule);
  }

  if (startGameBtn) {
    const readiness = getMatchReadiness(currentRoom);

    const canStartMatch =
      isHost &&
      readiness.ready &&
      (live || completed) &&
      !isStartingMatch;

    startGameBtn.disabled = !canStartMatch;
    startGameBtn.textContent = "START MATCH";

    startGameBtn.classList.toggle(
      "hidden",
      !canStartMatch
    );
  }

  console.log("AUCTION BUTTON CHECK", {
    isHost,
    currentUserId: currentUser.uid,
    roomHostId: currentRoom.hostId,
    roomStatus: status,
    startAuctionEnabled: start ? !start.disabled : false,
    matchReady: getMatchReadiness(currentRoom).ready
  });
}

// ======================================================
// RENDER ALL
// ======================================================

function renderEverything() {
  if (!currentRoom) return;

  renderRoomHeader();
  renderParticipants();
  renderCurrentPlayer();
  renderTeams();
  renderMySquad();
  renderActivity();
  renderResults();
  renderControls();
}

// ======================================================
// TIMER
// ======================================================

function startDisplayTimer() {
  if (displayTimer) clearInterval(displayTimer);

  displayTimer = setInterval(() => {
    if (!currentRoom || currentRoom.status !== "LIVE") return;

    const remaining = Math.max(
      0,
      Math.ceil(
        (Number(currentRoom.auctionEndsAt || 0) - Date.now()) / 1000
      )
    );

    safeText("timer", String(remaining));
  }, 250);
}

// ======================================================
// COPY ROOM CODE
// ======================================================

async function copyRoomCode() {
  const code = currentRoom?.roomCode;
  if (!code) return;

  try {
    await navigator.clipboard.writeText(code);
    toast("Room code copied.");
  } catch {
    toast("Room code: " + code);
  }
}

// ======================================================
// LEAVE ROOM
// ======================================================

function leaveRoom() {
  if (roomUnsubscribe) {
    roomUnsubscribe();
    roomUnsubscribe = null;
  }

  if (hostLoopTimer) {
    clearInterval(hostLoopTimer);
    hostLoopTimer = null;
  }

  currentRoom = null;
  currentRoomId = null;
  currentTeamId = null;
  isHost = false;

  aiBusy = false;
  isSettling = false;
  isStartingAuction = false;
  isStartingMatch = false;

  setScreen("home");
  toast("You left the room.");
}

// ======================================================
// EVENTS
// ======================================================

function connectEvents() {
  $("createRoomBtn")?.addEventListener("click", createRoom);
  $("joinRoomBtn")?.addEventListener("click", joinRoom);

  $("startAuctionBtn")?.addEventListener("click", startAuction);
  $("nextPlayerBtn")?.addEventListener("click", closeCurrentLot);
  $("bidBtn")?.addEventListener("click", placeBid);

  $("leaveRoomBtn")?.addEventListener("click", leaveRoom);
  $("copyRoomCodeBtn")?.addEventListener("click", copyRoomCode);

  $("createTeamSelect")?.addEventListener(
    "change",
    updateSelectedFranchise
  );

  $("roomCodeInput")?.addEventListener("input", event => {
    event.target.value = event.target.value
      .replace(/[^a-zA-Z0-9]/g, "")
      .toUpperCase();
  });

  document.querySelectorAll("[data-mode]").forEach(button => {
    button.addEventListener("click", () => {
      selectMode(button.dataset.mode);
    });
  });
}

// ======================================================
// START APPLICATION
// ======================================================

document.addEventListener("DOMContentLoaded", async () => {
  connectEvents();
  startDisplayTimer();
  await initializeAppPage();
});
