import math
import os
import random
import socket
import threading
import time

from flask import Flask, jsonify, render_template, request, send_from_directory
from flask_socketio import SocketIO, join_room, leave_room

app = Flask(__name__)
# async_handlers=False: हर खिलाड़ी के move events उसी क्रम में प्रोसेस हों
socketio = SocketIO(app, async_mode="threading", async_handlers=False)

WIDTH, HEIGHT = 900, 540
WALL = 10
GOAL_HEIGHT = 170
GOAL_TOP = (HEIGHT - GOAL_HEIGHT) / 2
GOAL_BOTTOM = GOAL_TOP + GOAL_HEIGHT
PUCK_R = 15
PADDLE_R = 26
WINNING_SCORE = 7

FPS = 60
SUBSTEPS = 4  # तेज़ पैडल/पक एक-दूसरे के आर-पार न निकलें
MAX_PUCK_SPEED = 15
MAX_PADDLE_SPEED = 45  # px प्रति फ्रेम

SLOTS = [
    {"team": "red", "x": 140, "y": HEIGHT * 0.33, "color": "#ff3b5c"},
    {"team": "blue", "x": WIDTH - 140, "y": HEIGHT * 0.33, "color": "#00d2ff"},
    {"team": "red", "x": 140, "y": HEIGHT * 0.67, "color": "#ff7b00"},
    {"team": "blue", "x": WIDTH - 140, "y": HEIGHT * 0.67, "color": "#00ff88"},
]

CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # O/0 और I/1 नहीं, ताकि code पढ़ने में गड़बड़ न हो
CODE_LENGTH = 4
MAX_ROOMS = 5  # load test: 5 भरे rooms ठीक चले, 10 पर गेम अटकने लगा

lock = threading.Lock()  # rooms और हर Room की state इसी lock के अंदर बदलें
rooms = {}  # code -> Room
sid_room = {}  # sid -> Room
loop_started = False


class Room:
    """एक room = एक अलग मैच।"""

    def __init__(self, code):
        self.code = code
        self.players = {}  # sid -> player
        self.spectators = []  # जगह खाली होने का इंतज़ार कर रहे sid
        self.puck = {}
        self.scores = {}
        self.winner = None
        self.reset_game()

    def reset_puck(self):
        self.puck["x"] = WIDTH / 2
        self.puck["y"] = HEIGHT / 2
        self.puck["vx"] = 5.5 * random.choice([-1, 1])
        self.puck["vy"] = random.choice([-4, -3, 3, 4])

    def reset_game(self):
        self.scores["red"] = self.scores["blue"] = 0
        self.winner = None
        self.reset_puck()

    def move_paddles(self, max_step):
        for p in self.players.values():
            dx, dy = p["tx"] - p["x"], p["ty"] - p["y"]
            dist = math.hypot(dx, dy)
            k = 1 if dist <= max_step else max_step / dist
            p["x"] += dx * k
            p["y"] += dy * k

    def hit_paddles(self, events):
        for p in self.players.values():
            dx, dy = self.puck["x"] - p["x"], self.puck["y"] - p["y"]
            dist = math.hypot(dx, dy)
            min_dist = PUCK_R + PADDLE_R
            if dist >= min_dist:
                continue
            if dist == 0:
                dx, dy, dist = (1 if p["team"] == "red" else -1), 0, 1
            nx, ny = dx / dist, dy / dist
            self.puck["x"] = p["x"] + nx * min_dist
            self.puck["y"] = p["y"] + ny * min_dist
            speed = min(math.hypot(self.puck["vx"], self.puck["vy"]) + 1.3, MAX_PUCK_SPEED)
            self.puck["vx"], self.puck["vy"] = nx * speed, ny * speed
            events.add("hit")

    def hit_walls(self, events):
        in_goal_mouth = GOAL_TOP < self.puck["y"] < GOAL_BOTTOM
        past_wall_line = self.puck["x"] < WALL or self.puck["x"] > WIDTH - WALL

        # गोल के अंदर जा चुका पक गोल के खंभों से टकराए, बाहर न खिसके
        if past_wall_line:
            top, bottom = GOAL_TOP + PUCK_R, GOAL_BOTTOM - PUCK_R
        else:
            top, bottom = WALL + PUCK_R, HEIGHT - WALL - PUCK_R

        if self.puck["y"] < top:
            self.puck["y"], self.puck["vy"] = top, abs(self.puck["vy"])
            events.add("wall")
        elif self.puck["y"] > bottom:
            self.puck["y"], self.puck["vy"] = bottom, -abs(self.puck["vy"])
            events.add("wall")

        if not in_goal_mouth and not past_wall_line:
            left, right = WALL + PUCK_R, WIDTH - WALL - PUCK_R
            if self.puck["x"] < left:
                self.puck["x"], self.puck["vx"] = left, abs(self.puck["vx"])
                events.add("wall")
            elif self.puck["x"] > right:
                self.puck["x"], self.puck["vx"] = right, -abs(self.puck["vx"])
                events.add("wall")

    def check_goal(self, events):
        if self.puck["x"] < 0:
            team = "blue"
        elif self.puck["x"] > WIDTH:
            team = "red"
        else:
            return
        self.scores[team] += 1
        events.add("goal")
        self.reset_puck()
        if self.scores[team] >= WINNING_SCORE:
            self.winner = team

    def step(self):
        """गेम को एक फ्रेम आगे बढ़ाता है और बजने वाली आवाज़ें लौटाता है।"""
        events = set()
        for _ in range(SUBSTEPS):
            if self.winner:
                break
            self.move_paddles(MAX_PADDLE_SPEED / SUBSTEPS)
            self.puck["x"] += self.puck["vx"] / SUBSTEPS
            self.puck["y"] += self.puck["vy"] / SUBSTEPS
            self.hit_paddles(events)
            self.hit_walls(events)
            self.check_goal(events)
        return events

    def snapshot(self, events=()):
        return {
            "players": [
                {
                    "slot": p["slot"],
                    "color": p["color"],
                    "x": round(p["x"], 1),
                    "y": round(p["y"], 1),
                }
                for p in self.players.values()
            ],
            "puck": {"x": round(self.puck["x"], 1), "y": round(self.puck["y"], 1)},
            "scores": dict(self.scores),
            "winner": self.winner,
            "sounds": list(events),
        }

    def add(self, sid):
        """खाली जगह हो तो खिलाड़ी, वरना दर्शक; player_assigned का डेटा लौटाता है।"""
        used = {p["slot"] for p in self.players.values()}
        slot = next((i for i in range(len(SLOTS)) if i not in used), None)
        if slot is None:
            self.spectators.append(sid)
            return {"slot": -1, "team": "spectator"}
        info = SLOTS[slot]
        self.players[sid] = {**info, "slot": slot, "tx": info["x"], "ty": info["y"]}
        return {"slot": slot, "team": info["team"], "color": info["color"]}

    def remove(self, sid):
        """दर्शक को जगह मिली हो तो (sid, player_assigned डेटा) लौटाता है।"""
        if sid in self.spectators:
            self.spectators.remove(sid)
        elif self.players.pop(sid, None) and self.spectators:
            promoted = self.spectators.pop(0)
            return promoted, self.add(promoted)
        return None


def game_loop():
    next_tick = time.perf_counter()
    while True:
        next_tick += 1 / FPS
        delay = next_tick - time.perf_counter()
        if delay > 0:
            time.sleep(delay)
        else:
            next_tick = time.perf_counter()  # पिछड़ गए तो फ्रेम छोड़ दें

        with lock:
            states = [(r.code, r.snapshot(r.step())) for r in rooms.values()]
        for code, state in states:
            socketio.emit("state_update", state, to=code)


def new_code():
    while True:
        code = "".join(random.choices(CODE_CHARS, k=CODE_LENGTH))
        if code not in rooms:
            return code


def leave_current_room(sid):
    with lock:
        room = sid_room.pop(sid, None)
        if not room:
            return
        promoted = room.remove(sid)
        if not room.players:
            del rooms[room.code]  # आखिरी खिलाड़ी गया, room बंद
    leave_room(room.code)
    if promoted:
        socketio.emit("player_assigned", promoted[1], to=promoted[0])


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/manifest.json")
def manifest():
    return jsonify(
        id="/",
        name="Neon Air Hockey 4P",
        short_name="AirHockey",
        start_url="/",
        scope="/",
        display="fullscreen",
        orientation="landscape",
        background_color="#0b0f19",
        theme_color="#0b0f19",
        icons=[
            {"src": "/static/icon-192.png", "sizes": "192x192", "type": "image/png"},
            {"src": "/static/icon-512.png", "sizes": "512x512", "type": "image/png"},
            {
                "src": "/static/icon-512.png",
                "sizes": "512x512",
                "type": "image/png",
                "purpose": "maskable",
            },
        ],
    )


# service worker root से ही serve होना चाहिए ताकि पूरा ऐप उसके scope में आए
@app.route("/sw.js")
def service_worker():
    return send_from_directory("static", "sw.js", max_age=0)


@socketio.on("join_game")
def handle_join(data):
    """code न हो तो नया room। create=True (शेयर लिंक/reconnect) बंद हो चुके room को फिर खोलता है।"""
    global loop_started
    data = data if isinstance(data, dict) else {}
    code = str(data.get("code") or "").strip().upper()
    if code and (len(code) != CODE_LENGTH or any(c not in CODE_CHARS for c in code)):
        return {"error": "Room code सही नहीं है"}

    leave_current_room(request.sid)
    with lock:
        if code not in rooms:
            if code and not data.get("create"):
                return {"error": "इस code का कोई room नहीं मिला"}
            if len(rooms) >= MAX_ROOMS:
                return {"error": "सर्वर भरा हुआ है, थोड़ी देर बाद कोशिश करें"}
            code = code or new_code()
            rooms[code] = Room(code)
        room = sid_room[request.sid] = rooms[code]
        assigned = room.add(request.sid)
        join_room(code)
        if not loop_started:
            loop_started = True
            socketio.start_background_task(game_loop)
    return {"code": code, **assigned}


@socketio.on("leave_game")
def handle_leave():
    leave_current_room(request.sid)


@socketio.on("move_paddle")
def handle_move(data):
    try:
        x, y = float(data["x"]), float(data["y"])
    except (KeyError, TypeError, ValueError):
        return
    if not (math.isfinite(x) and math.isfinite(y)):
        return

    with lock:
        room = sid_room.get(request.sid)
        player = room and room.players.get(request.sid)
        if not player:
            return
        # अपनी टीम के आधे कोर्ट में सीमित रखें
        if player["team"] == "red":
            low, high = WALL + PADDLE_R, WIDTH / 2 - PADDLE_R - 4
        else:
            low, high = WIDTH / 2 + PADDLE_R + 4, WIDTH - WALL - PADDLE_R
        player["tx"] = max(low, min(high, x))
        player["ty"] = max(WALL + PADDLE_R, min(HEIGHT - WALL - PADDLE_R, y))


@socketio.on("restart_game")
def handle_restart():
    with lock:
        room = sid_room.get(request.sid)
        if room and request.sid in room.players:
            room.reset_game()


@socketio.on("disconnect")
def handle_disconnect(*_):
    leave_current_room(request.sid)


def lan_ip():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))  # UDP: कोई पैकेट नहीं जाता
            return s.getsockname()[0]
        except OSError:
            return "127.0.0.1"


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    print(f"\n  Phone (same Wi-Fi): http://{lan_ip()}:{port}")
    print(f"  This computer:      http://localhost:{port}\n", flush=True)
    socketio.run(app, host="0.0.0.0", port=port, allow_unsafe_werkzeug=True)
