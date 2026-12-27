"""Global plugin for NVDA in the trial of loep: says what NVDA speaks, and presses keys through NVDA.

It lives in the scratchpad of a portable copy that is thrown away afterwards. It listens on 127.0.0.1 for one
connection at a time. Every line is one JSON object. NVDA sends {"event": "speech", "text": [...], "langs": [...]} for
each thing it is about to speak and {"event": "cancel"} when it breaks off. The other side sends {"id", "do", ...}:

  key   press a key the way NVDA gets it from a keyboard; what NVDA has no command for goes on to the program
  front bring the window whose title holds "title" to the front
  state where NVDA is: the document, browse or focus mode, the place of the cursor, the window in front
"""

import ctypes
import json
import os
import socket
import threading
import time

import api
import buildVersion
import globalPluginHandler
import inputCore
import queueHandler
import textInfos
from keyboardHandler import KeyboardInputGesture
from logHandler import log
from speech import extensions
from speech.commands import LangChangeCommand

user32 = ctypes.windll.user32
VK_MENU = 0x12
KEYUP = 2


def titleOf(handle):
	buffer = ctypes.create_unicode_buffer(512)
	user32.GetWindowTextW(ctypes.c_void_p(handle), buffer, 512)
	return buffer.value


def toFront(title):
	found = []
	kind = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

	def each(handle, _):
		if user32.IsWindowVisible(ctypes.c_void_p(handle)) and title in titleOf(handle):
			found.append(handle)
		return True

	user32.EnumWindows(kind(each), None)
	if not found:
		return False
	handle = ctypes.c_void_p(found[0])
	user32.SetForegroundWindow(handle)
	if title not in titleOf(user32.GetForegroundWindow()):
		# Windows only lets a program that just had input take the front.
		user32.keybd_event(VK_MENU, 0, 0, 0)
		user32.SetForegroundWindow(handle)
		user32.keybd_event(VK_MENU, 0, KEYUP, 0)
	return title in titleOf(user32.GetForegroundWindow())


def state():
	focus = api.getFocusObject()
	document = focus.treeInterceptor
	answer = {
		"nvda": buildVersion.version,
		"foreground": titleOf(user32.GetForegroundWindow()),
		"focus": {"name": focus.name, "role": str(focus.role)},
		"document": None,
	}
	if document is not None:
		answer["document"] = document.documentConstantIdentifier
		answer["ready"] = bool(document.isReady)
		answer["focusMode"] = bool(document.passThrough)
		if document.isReady:
			caret = document.makeTextInfo(textInfos.POSITION_CARET)
			answer["position"] = caret.bookmark.startOffset
	return answer


class GlobalPlugin(globalPluginHandler.GlobalPlugin):
	def __init__(self):
		super().__init__()
		self.connection = None
		self.lock = threading.Lock()
		extensions.pre_speech.register(self.onSpeech)
		extensions.pre_speechCanceled.register(self.onCancel)
		self.server = socket.create_server(("127.0.0.1", int(os.environ.get("LOEP_NVDA_PORT", "4790"))))
		threading.Thread(target=self.serve, daemon=True).start()

	def terminate(self):
		extensions.pre_speech.unregister(self.onSpeech)
		extensions.pre_speechCanceled.unregister(self.onCancel)
		self.server.close()
		super().terminate()

	def send(self, message):
		message["at"] = round(time.time() * 1000)
		with self.lock:
			if self.connection is None:
				return
			try:
				self.connection.sendall((json.dumps(message) + "\n").encode("utf-8"))
			except OSError:
				self.connection = None

	def onSpeech(self, speechSequence):
		self.send({
			"event": "speech",
			"text": [item for item in speechSequence if isinstance(item, str)],
			"langs": [item.lang for item in speechSequence if isinstance(item, LangChangeCommand) and item.lang],
		})

	def onCancel(self):
		self.send({"event": "cancel"})

	def serve(self):
		while True:
			try:
				connection, _ = self.server.accept()
			except OSError:
				return
			# NVDA gives every socket a limit of ten seconds; here a silence between two requests is normal.
			connection.settimeout(None)
			with self.lock:
				self.connection = connection
			try:
				for line in connection.makefile("r", encoding="utf-8"):
					queueHandler.queueFunction(queueHandler.eventQueue, self.handle, json.loads(line))
			except OSError:
				log.info("loep: connection ended")

	def handle(self, request):
		answer = {"id": request["id"]}
		try:
			if request["do"] == "key":
				inputCore.manager.emulateGesture(KeyboardInputGesture.fromName(request["name"]))
			elif request["do"] == "front":
				answer["result"] = toFront(request["title"])
			elif request["do"] == "state":
				answer["result"] = state()
			else:
				raise ValueError("unknown request")
		except Exception as error:
			log.exception("loep: request failed")
			answer["error"] = repr(error)
		self.send(answer)
