"use strict";

const { Hub } = require("./realtime");

/** Ortak listeyi açık tutan üyelere değişiklikleri anında bildirir. */
const rooms = new Map();

const hub = new Hub({
  onDrop: (conn) => {
    const room = rooms.get(conn.meta.playlistId);
    room?.delete(conn);
    if (room && !room.size) rooms.delete(conn.meta.playlistId);
  },
});

function join(playlistId, userId) {
  const conn = hub.connect({ playlistId, userId });
  if (!rooms.has(playlistId)) rooms.set(playlistId, new Set());
  rooms.get(playlistId).add(conn);
  return conn;
}

function publish(playlistId, message) {
  for (const conn of rooms.get(playlistId) ?? []) conn.send(message);
}

/** Erişimi biten üyenin (userId yoksa herkesin) bağlantısını kapatır. */
function close(playlistId, reason, userId = null) {
  for (const conn of [...(rooms.get(playlistId) ?? [])]) {
    if (userId === null || conn.meta.userId === userId) conn.close(1008, reason);
  }
}

module.exports = { hub, join, publish, close };
