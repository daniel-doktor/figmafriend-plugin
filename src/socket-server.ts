import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { randomUUID } from 'crypto';

interface ClientInfo {
  id: string;
  channel?: string;
}

type MessageEnvelope = Record<string, unknown> & { type?: string; channel?: string };

const DEFAULT_PORT = 3055;
const port = Number(process.env.PORT || DEFAULT_PORT);

const server = createServer();
const wss = new WebSocketServer({ server });

const clients = new Map<WebSocket, ClientInfo>();
const channels = new Map<string, Set<WebSocket>>();

function send(socket: WebSocket, payload: unknown) {
  if (socket.readyState !== WebSocket.OPEN) return;
  try {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    socket.send(data);
  } catch (error) {
    console.error('[socket-server] Failed to send payload', error);
  }
}

function broadcast(channel: string, payload: unknown, exclude?: WebSocket) {
  const sockets = channels.get(channel);
  if (!sockets) return;

  for (const socket of sockets) {
    if (socket === exclude || socket.readyState !== WebSocket.OPEN) continue;
    send(socket, payload);
  }
}

function leaveChannel(socket: WebSocket, channel?: string) {
  if (!channel) return;
  const sockets = channels.get(channel);
  if (!sockets) return;

  sockets.delete(socket);
  if (sockets.size === 0) {
    channels.delete(channel);
  }
}

wss.on('connection', (socket, request) => {
  const id = randomUUID();
  clients.set(socket, { id });

  const remote = request.socket.remoteAddress ?? 'unknown';
  console.log(`[socket-server] Client ${id} connected from ${remote}`);

  socket.on('message', (raw) => {
    let data: MessageEnvelope;
    try {
      data = JSON.parse(raw.toString());
    } catch (error) {
      console.warn('[socket-server] Received non-JSON payload, ignoring');
      send(socket, {
        type: 'system',
        message: {
          result: false,
          error: 'Invalid JSON payload',
        },
      });
      return;
    }

    const { type } = data;

    if (type === 'join') {
      const channel = typeof data.channel === 'string' ? data.channel.trim() : '';
      if (!channel) {
        send(socket, {
          type: 'system',
          message: {
            result: false,
            error: 'Channel name is required to join',
          },
        });
        return;
      }

      const info = clients.get(socket);
      if (!info) return;

      if (info.channel && info.channel !== channel) {
        leaveChannel(socket, info.channel);
      }

      info.channel = channel;

      if (!channels.has(channel)) {
        channels.set(channel, new Set());
      }
      channels.get(channel)!.add(socket);

      console.log(`[socket-server] Client ${id} joined channel ${channel}`);

      const responseMessage: Record<string, unknown> = {
        result: true,
      };
      if (typeof data.id !== 'undefined') {
        responseMessage.id = data.id;
      }

      send(socket, {
        type: 'system',
        channel,
        message: responseMessage,
      });
      return;
    }

    const info = clients.get(socket);
    if (!info || !info.channel) {
      send(socket, {
        type: 'system',
        message: {
          result: false,
          error: 'Join a channel before sending messages',
        },
      });
      return;
    }

    if (type === 'ping') {
      send(socket, {
        type: 'system',
        channel: info.channel,
        message: { result: true, type: 'pong' },
      });
      return;
    }

    const envelope = {
      id: data.id,
      type: data.type === "join" ? "join" : "message",
      channel: info.channel,
      message: data.message,
    };

    const commandName =
      typeof data.message === 'object' && data.message && 'command' in data.message
        ? String((data.message as any).command || '')
        : '';

    if (commandName === 'join_channel') {
      // Forward to all connected clients regardless of channel membership
      for (const [clientSocket] of clients.entries()) {
        if (clientSocket === socket || clientSocket.readyState !== WebSocket.OPEN) continue;
        send(clientSocket, envelope);
      }
      return;
    }

    broadcast(info.channel, envelope, socket);
  });

  socket.on('close', () => {
    const info = clients.get(socket);
    console.log(`[socket-server] Client ${id} disconnected`);
    if (info) {
      leaveChannel(socket, info.channel);
      clients.delete(socket);
    }
  });

  socket.on('error', (error) => {
    console.error(`[socket-server] Client ${id} error`, error);
  });
});

server.listen(port, () => {
  console.log(`[socket-server] Listening on ws://localhost:${port}`);
});
