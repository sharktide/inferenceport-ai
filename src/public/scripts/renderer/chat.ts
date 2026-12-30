/*
Copyright 2026 InferencePort LLC

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

	http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
*/

//@ts-nocheck

import { showNotification } from "../helper/notification.js";
import { loadOrgPolicy, onOrgPolicyChange } from "../helper/orgPolicy.js";
import { openSignInRequiredModal } from "../helper/signInRequired.js";
import {
	BILLING_PORTAL_URL,
	buildUpgradePlanCards,
	escapeSubscriptionHtml,
	installExternalUrlHandler,
	normalizeUpgradePlanKey,
} from "../helper/subscriptionUpgradeUi.js";
import {
	mergeLocalAndRemoteSessions,
	safeCallRemote,
	isOffline,
} from "../helper/sync.js";
import * as toolSettings from "../helper/toolSettings.js";
import {
	initMediaLibrary,
	openMediaPicker,
	mediaItemToAttachment,
	openMediaTrashOverlay,
} from "./mediaLibrary.js";

const dataDir = window.ollama.getPath();

const sessionFile = `${dataDir}/sessions.json`;
const LAST_ACCESS_KEY = "session-last-access";
type UserContentPart =
	| { type: "text"; text: string }
	| { type: "image_url"; image_url: { url: string } };

interface AttachedTextFile {
	type: "text";
	name: string;
	content: string;
	previewDataUrl?: string;
	previewMimeType?: string;
	mediaId?: string;
}

interface AttachedImageFile {
	type: "image";
	name: string;
	mimeType: string;
	base64: string;
	mediaId?: string;
}

type AttachedFile = AttachedTextFile | AttachedImageFile;

type CustomToolLanguage =
	| "javascript"
	| "typescript"
	| "python"
	| "cpp"
	| "c"
	| "rust"
	| "java"
	| "go"
	| "ruby"
	| "php"
	| "swift"
	| "powershell";

type CustomToolManifest = {
	id: string;
	name: string;
	functionality: string;
	version?: string;
	releaseNotes?: string;
	websiteUrl?: string;
	language: CustomToolLanguage;
	codeFile: string;
	codeHash?: string;
	authorEmail: string;
	authorUserId?: string | null;
	openai: {
		functionName: string;
		description: string;
		parameters: {
			type: "object";
			properties: Record<string, unknown>;
			required?: string[];
			additionalProperties?: boolean;
		};
	};
	requirements: {
		runtime: string[];
		build: string[];
	};
	userInputs?: CustomToolUserInput[];
	visibility: "private" | "public" | "unlisted";
	published: boolean;
	createdAt: string;
	updatedAt: string;
	registry?: {
		source: "lightning";
		uploadedAt?: string;
		updatedAt?: string;
	};
};

type CustomToolUserInput = {
	name: string;
	label?: string;
	description?: string;
	required?: boolean;
	secret?: boolean;
};

type CustomToolRegistryRecord = {
	id: string;
	name: string;
	functionality: string;
	version?: string;
	releaseNotes?: string;
	websiteUrl?: string;
	language: CustomToolLanguage;
	authorEmail: string;
	authorUserId?: string | null;
	codeHash?: string;
	visibility: "public" | "unlisted";
	publishedAt: string;
	updatedAt: string;
	requirements: {
		runtime: string[];
		build: string[];
	};
	userInputs?: CustomToolUserInput[];
	openai: {
		functionName: string;
		description: string;
		parameters: {
			type: "object";
			properties: Record<string, unknown>;
			required?: string[];
			additionalProperties?: boolean;
		};
	};
	files: {
		manifestPath: string;
		codePath: string;
	};
};

const RASTER_IMAGE_EXTENSIONS = new Set([
	"jpg",
	"jpeg",
	"png",
	"gif",
	"webp",
	"bmp",
	"ico",
	"tiff",
	"tif",
	"avif",
]);

function getFileExtension(filename: string): string {
	return filename.split(".").pop()?.toLowerCase() ?? "";
}

function isRasterImageFile(filename: string): boolean {
	return RASTER_IMAGE_EXTENSIONS.has(getFileExtension(filename));
}

function isSvgFilename(filename: string): boolean {
	return getFileExtension(filename) === "svg";
}

function isSvgFile(file: File): boolean {
	return isSvgFilename(file.name) || file.type === "image/svg+xml";
}

function isNonSvgImageFile(file: File): boolean {
	if (isSvgFile(file)) return false;
	return file.type.startsWith("image/") || isRasterImageFile(file.name);
}

function svgTextToPreviewDataUrl(svgText: string): string {
	const encoded = encodeURIComponent(svgText);
	return `data:image/svg+xml;charset=utf-8,${encoded}`;
}

function readFileAsBase64(file: File): Promise<{ base64: string; mimeType: string }> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const result = reader.result as string;
			const commaIdx = result.indexOf(",");
			const meta = result.slice(0, commaIdx);
			const base64 = result.slice(commaIdx + 1);
			const mimeType = meta.replace("data:", "").replace(";base64", "");
			resolve({ base64, mimeType });
		};
		reader.onerror = () =>
			reject(reader.error ?? new Error("Failed to read image file"));
		reader.readAsDataURL(file);
	});
}

function loadLastAccessMap(): Record<string, number> {
	try {
		return JSON.parse(localStorage.getItem(LAST_ACCESS_KEY) || "{}");
	} catch {
		return {};
	}
}

function saveLastAccessMap() {
	try {
		localStorage.setItem(LAST_ACCESS_KEY, JSON.stringify(lastAccessMap));
	} catch {}
}

let lastAccessMap = loadLastAccessMap();

function getMessageText(content: string | UserContentPart[]): string {
	if (typeof content === "string") return content;
	return content
		.filter((p): p is { type: "text"; text: string } => p.type === "text")
		.map((p) => p.text)
		.join("\n");
}

function getMessageImages(content: string | UserContentPart[]): string[] {
	if (typeof content === "string") return [];
	return content
		.filter(
			(p): p is { type: "image_url"; image_url: { url: string } } =>
				p.type === "image_url",
		)
		.map((p) => p.image_url.url);
}

function cloneJson<T>(value: T): T {
	return structuredClone(value) as T;
}

const LEGACY_ROOT_JSON_KEY = "__historyRootJson";

function normalizeMessageFromActiveVersion(message: any): any {
	if (!message || typeof message !== "object") return message;
	if (!Array.isArray(message.versions) || message.versions.length === 0) {
		return message;
	}
	const idx =
		typeof message.currentVersionIdx === "number" &&
		Number.isFinite(message.currentVersionIdx)
			? Math.max(0, Math.min(message.currentVersionIdx, message.versions.length - 1))
			: 0;
	message.currentVersionIdx = idx;
	const active = message.versions[idx] || {};
	if (!Array.isArray(active.tail)) active.tail = [];
	if (typeof active.content === "undefined" || active.content === null) {
		active.content = message.content ?? "";
	}
	message.versions[idx] = active;
	message.content = active.content;
	if (Array.isArray(active.tool_calls) && !Array.isArray(message.tool_calls)) {
		message.tool_calls = cloneJson(active.tool_calls);
	}
	if (Array.isArray(active.toolCalls) && !Array.isArray(message.tool_calls)) {
		message.tool_calls = cloneJson(active.toolCalls);
	}
	return message;
}

function extractFlatHistoryFromTree(rootMessage: any): any[] {
	if (!rootMessage || typeof rootMessage !== "object") return [];
	const history: any[] = [];
	const toFlatEntry = (node: any): any => {
		const cloned = cloneJson(node);
		normalizeMessageFromActiveVersion(cloned);
		if (Array.isArray(cloned.versions)) {
			cloned.versions = cloned.versions.map((version: any) => ({
				...version,
				tail: [],
			}));
		}
		return cloned;
	};
	// NOTE: normalizeMessageFromActiveVersion is called only in toFlatEntry,
	// not again in walk — avoids the previous double-normalize per message.
	const walk = (node: any): void => {
		if (!node || typeof node !== "object") return;
		history.push(toFlatEntry(node));
		const versions = Array.isArray(node.versions) ? node.versions : [];
		const idx =
			typeof node.currentVersionIdx === "number"
				? Math.max(0, Math.min(node.currentVersionIdx, versions.length - 1))
				: 0;
		const active = versions[idx] || null;
		const tail = active && Array.isArray(active.tail) ? active.tail : [];
		for (const child of tail) {
			walk(child);
			if (
				child?.role === "user" &&
				Array.isArray(child?.versions) &&
				child.versions.length > 1
			) {
				break;
			}
		}
	};
	walk(rootMessage);
	return history;
}

// ─── Flat history memo cache ───────────────────────────────────────────────
// Key: sessionId. Value: { root reference, flat array }.
// Invalidated in setSessionHistoryRoot so the next getSessionFlatHistory
// call re-walks. Using a reference equality check avoids hashing the tree.
const sessionFlatHistoryCache = new Map<string, { root: any; flat: any[] }>();

function normalizeSessionHistoryShape(session: any, sessionId?: string): void {
	if (!session || typeof session !== "object") return;
	const rawHistory = Array.isArray(session.history) ? session.history : [];
	const legacyRootRaw =
		typeof session[LEGACY_ROOT_JSON_KEY] === "string"
			? session[LEGACY_ROOT_JSON_KEY].trim()
			: "";

	if (!rawHistory.length && !legacyRootRaw) {
		session.history = [];
		delete session[LEGACY_ROOT_JSON_KEY];
		if (sessionId) {
			sessionHistoryRoots.delete(sessionId);
			sessionFlatHistoryCache.delete(sessionId);
		}
		return;
	}

	let root: any | null = null;

	if (legacyRootRaw) {
		try {
			root = cloneAndRepairTree(JSON.parse(legacyRootRaw));
		} catch {
			root = null;
		}
	}

	if (!root) {
		const looksTree =
			rawHistory.length === 1 &&
			rawHistory[0] &&
			typeof rawHistory[0] === "object" &&
			Array.isArray(rawHistory[0].versions);

		if (looksTree) {
			root = cloneAndRepairTree(rawHistory[0]);
		} else {
			const nodes = rawHistory.map((entry: any) =>
				ensureMessageVersioningShape(cloneJson(entry)),
			);
			root = nodes[0] || null;
			for (let i = 1; i < nodes.length; i++) {
				appendEntriesToActiveLeaf(root, [nodes[i]]);
			}
		}
	}

	if (!root) {
		session.history = [];
		if (sessionId) {
			sessionHistoryRoots.delete(sessionId);
			sessionFlatHistoryCache.delete(sessionId);
		}
		delete session[LEGACY_ROOT_JSON_KEY];
		return;
	}

	session.history = [root];
	if (sessionId) {
		sessionHistoryRoots.set(sessionId, root);
		sessionFlatHistoryCache.delete(sessionId);
	}
	delete session[LEGACY_ROOT_JSON_KEY];
}

// Lazy normalization: tracks which sessions have been normalized already.
// On load we skip the eager full-pass; each session is normalized on first access.
const normalizedSessionIds = new Set<string>();

function ensureSessionNormalized(sessionId: string): void {
	if (normalizedSessionIds.has(sessionId)) return;
	normalizedSessionIds.add(sessionId);
	normalizeSessionHistoryShape(sessions[sessionId], sessionId);
}

// Called at startup — does NOT walk every session tree immediately.
// Tree normalization is deferred to first access via ensureSessionNormalized.
function normalizeAllSessionHistories(allSessions: Record<string, any>): void {
	// Only process sessions that have legacy root JSON, since those can't be
	// deferred (the raw JSON field would persist to disk if not cleaned up).
	for (const [sessionId, session] of Object.entries(allSessions || {})) {
		if (
			typeof session?.[LEGACY_ROOT_JSON_KEY] === "string" &&
			session[LEGACY_ROOT_JSON_KEY].trim()
		) {
			normalizeSessionHistoryShape(session, sessionId);
			normalizedSessionIds.add(sessionId);
		}
		// All other sessions: mark as NOT normalized so first access triggers it.
	}
}

function ensureMessageVersioningShape(message: any): any {
	ensureMessageMetadata(message);
	if (!Array.isArray(message.versions) || message.versions.length === 0) {
		message.versions = [createMessageVersion(message.content)];
		message.currentVersionIdx = 0;
	}
	const idx = Math.max(
		0,
		Math.min(Number(message.currentVersionIdx || 0), message.versions.length - 1),
	);
	message.currentVersionIdx = idx;
	if (!Array.isArray(message.versions[idx].tail)) message.versions[idx].tail = [];
	if (typeof message.versions[idx].content === "undefined") {
		message.versions[idx].content = cloneMessageContent(message.content);
	}
	message.content = cloneMessageContent(message.versions[idx].content);
	return message;
}

function getActiveVersionNode(message: any): any {
	if (!message || typeof message !== "object") return null;
	ensureMessageVersioningShape(message);
	return message.versions[message.currentVersionIdx];
}

function cloneAndRepairTree(rootMessage: any): any {
	const cloned = cloneJson(rootMessage);
	const walk = (node: any) => {
		if (!node || typeof node !== "object") return;
		ensureMessageVersioningShape(node);
		const active = getActiveVersionNode(node);
		for (const child of active?.tail || []) walk(child);
	};
	walk(cloned);
	return cloned;
}

function getActiveLeafMessage(rootMessage: any): any {
	let current = rootMessage;
	while (current) {
		const active = getActiveVersionNode(current);
		const tail = Array.isArray(active?.tail) ? active.tail : [];
		if (!tail.length) return current;
		current = tail[tail.length - 1];
	}
	return rootMessage;
}

function appendEntriesToActiveLeaf(rootMessage: any, entries: any[] = []): any {
	if (!rootMessage || !entries.length) return rootMessage;
	const leaf = getActiveLeafMessage(rootMessage);
	const active = getActiveVersionNode(leaf);
	active.tail = [...(active.tail || []), ...entries];
	return rootMessage;
}

// Fast in-place append — skips the full deep-clone used by the safe path.
// Use only during streaming where you already own the root reference.
function appendToActiveLeafInPlace(root: any, entries: any[]): void {
	if (!root || !entries.length) return;
	const leaf = getActiveLeafMessage(root);
	const active = getActiveVersionNode(leaf);
	active.tail = [...(active.tail || []), ...entries];
}

function findMessageContext(rootMessage: any, targetId: string) {
	if (!rootMessage || !targetId) return null;
	if (rootMessage.id === targetId) {
		return { message: rootMessage, parent: null, parentTail: null, index: -1 };
	}
	const search = (message: any): any => {
		const active = getActiveVersionNode(message);
		const tail = Array.isArray(active?.tail) ? active.tail : [];
		for (let i = 0; i < tail.length; i++) {
			const child = tail[i];
			if (child?.id === targetId) {
				return { message: child, parent: message, parentTail: tail, index: i };
			}
			const nested = search(child);
			if (nested) return nested;
		}
		return null;
	};
	return search(rootMessage);
}

function findAndUpdateMessage(rootMessage: any, targetId: string, updateFn: (msg: any) => void): boolean {
	if (!rootMessage || !targetId) return false;
	if (rootMessage.id === targetId) {
		updateFn(rootMessage);
		return true;
	}
	const search = (message: any): boolean => {
		const active = getActiveVersionNode(message);
		const tail = Array.isArray(active?.tail) ? active.tail : [];
		for (const child of tail) {
			if (child?.id === targetId) {
				updateFn(child);
				return true;
			}
			if (search(child)) return true;
		}
		return false;
	};
	return search(rootMessage);
}

const sessionHistoryRoots = new Map<string, any>();

function ensureSessionHistoryRoot(session: any, sessionId?: string): any | null {
	if (!session) return null;

	// Trigger lazy normalization on first access using shared helper
	if (sessionId) {
		ensureSessionNormalized(sessionId);
	}

	if (sessionId && sessionHistoryRoots.has(sessionId)) {
		return sessionHistoryRoots.get(sessionId);
	}

	const legacyRootRaw =
		typeof session[LEGACY_ROOT_JSON_KEY] === "string"
			? session[LEGACY_ROOT_JSON_KEY].trim()
			: "";
	if (legacyRootRaw) {
		try {
			const parsed = cloneAndRepairTree(JSON.parse(legacyRootRaw));
			if (sessionId) sessionHistoryRoots.set(sessionId, parsed);
			session.history = parsed ? [parsed] : [];
			delete session[LEGACY_ROOT_JSON_KEY];
			return parsed;
		} catch {
			delete session[LEGACY_ROOT_JSON_KEY];
		}
	}
	const history = Array.isArray(session.history) ? session.history : [];
	if (!history.length) {
		if (sessionId) sessionHistoryRoots.delete(sessionId);
		return null;
	}
	if (Array.isArray(history[0]?.versions) && history.length === 1) {
		const root = cloneAndRepairTree(history[0]);
		session.history = root ? [root] : [];
		if (sessionId) sessionHistoryRoots.set(sessionId, root);
		delete session[LEGACY_ROOT_JSON_KEY];
		return root;
	}
	const nodes = history.map((entry: any) => ensureMessageVersioningShape(cloneJson(entry)));
	const root = nodes[0];
	for (let i = 1; i < nodes.length; i++) {
		appendEntriesToActiveLeaf(root, [nodes[i]]);
	}
	session.history = root ? [root] : [];
	if (sessionId) sessionHistoryRoots.set(sessionId, root);
	delete session[LEGACY_ROOT_JSON_KEY];
	return root;
}

function setSessionHistoryRoot(session: any, root: any, sessionId?: string): void {
	const normalizedRoot = root ? cloneAndRepairTree(root) : null;
	if (normalizedRoot) {
		session.history = [normalizedRoot];
		if (sessionId) {
			sessionHistoryRoots.set(sessionId, normalizedRoot);
			sessionFlatHistoryCache.delete(sessionId);
		}
	} else {
		session.history = [];
		if (sessionId) {
			sessionHistoryRoots.delete(sessionId);
			sessionFlatHistoryCache.delete(sessionId);
		}
	}
	delete session[LEGACY_ROOT_JSON_KEY];
}

function getSessionFlatHistory(session: any, sessionId?: string): any[] {
	const root = ensureSessionHistoryRoot(session, sessionId);
	if (!root) return [];

	// Memo: if same root reference, return cached flat array
	if (sessionId) {
		const cached = sessionFlatHistoryCache.get(sessionId);
		if (cached && cached.root === root) return cached.flat;
	}

	const flat = extractFlatHistoryFromTree(root);
	if (sessionId) {
		sessionFlatHistoryCache.set(sessionId, { root, flat });
	}
	return flat;
}

// ─────────────────────────────────────────────────────────────────────────────

function processTextForDisplay(text: string): string {
	text = text.replace(/<session_name>[\s\S]*?<\/session_name>/gi, "").trim();
	let result = '';
	let i = 0;
	while (i < text.length) {
		const svgStart = text.indexOf('```svg', i);
		if (svgStart === -1) {
			result += text.slice(i);
			break;
		}
		result += text.slice(i, svgStart) + '[SVG Image]';
		const svgEnd = text.indexOf('```', svgStart + 6);
		if (svgEnd === -1) {
			break;
		}
		i = svgEnd + 3;
	}
	return result;
}

const chatBox = document.getElementById("chat-box") as HTMLDivElement;
const input = document.getElementById("chat-input") as HTMLInputElement;
const form = document.getElementById("chat-form") as HTMLFormElement;
const stopBtn = document.getElementById("stop-btn") as HTMLButtonElement;
const modelSelect = document.getElementById(
	"model-select",
) as HTMLSelectElement;
const hostSelect = document.getElementById(
	"host-select",
) as HTMLSelectElement | null;

const sessionList = document.getElementById("session-list") as HTMLDivElement;
const newSessionBtn = document.getElementById(
	"new-session-btn",
) as HTMLButtonElement;
const chatPanel = document.querySelector(".chat-panel") as HTMLElement | null;
const welcomeHero = document.getElementById(
	"welcome-hero",
) as HTMLDivElement | null;
const welcomeCards = document.getElementById(
	"welcome-cards",
) as HTMLDivElement | null;
const fileInput = document.getElementById("file-upload") as HTMLInputElement;
let imageInput = document.getElementById("image-upload") as HTMLInputElement | null;
if (!imageInput) {
	imageInput = document.createElement("input");
	imageInput.type = "file";
	imageInput.id = "image-upload";
	imageInput.multiple = true;
	imageInput.accept = "image/*";
	imageInput.style.display = "none";
	fileInput.insertAdjacentElement("afterend", imageInput);
}
const attachBtn = document.getElementById("attach-btn") as HTMLButtonElement;
const fileBar = document.getElementById("file-preview-bar") as HTMLDivElement;
const remoteHostAlias = document.getElementById(
	"remote-host-alias",
) as HTMLInputElement | null;
const toolsBtn = document.getElementById("tools-btn") as HTMLButtonElement | null;
const toolsBtnMini = document.getElementById(
	"tools-btn-mini",
) as HTMLButtonElement | null;
const toolsLabel = document.getElementById("tools-text") as HTMLSpanElement | null;
const textarea = document.getElementById("chat-input") as HTMLTextAreaElement;
const typingBar = textarea.closest(".typing-bar") as HTMLDivElement;
const TOOLS_UNSUPPORTED_HTML =
	'The selected model does not support tools (web search, image generation, video generation, or audio/SFX generation). Get a model that does from the <a href="../marketplace/ollama.html">marketplace</a>.';
const lightningToggleTop = document.getElementById(
	"lightning-toggle-top",
) as ToggleSwitchElement | null;
const lightningToggleSidebar = document.getElementById(
	"lightning-toggle-sidebar",
) as HTMLInputElement | null;
const lightningToggleStatus = document.getElementById(
	"lightning-toggle-status",
) as ToggleSwitchElement | null;
const sidebarControls = document.getElementById(
	"sidebar-controls",
) as HTMLDivElement | null;
const lightningModeDescription = document.getElementById(
    "lightning-mode-description",
) as HTMLSpanElement | null;
const lightningModeBanner = document.querySelector<HTMLElement>(".lightning-sidebar-banner");
const sidebarChatPane = document.getElementById("sidebar-chat-pane") as HTMLDivElement | null;
const sidebarMediaPane = document.getElementById("sidebar-media-pane") as HTMLDivElement | null;
const sidebarTrashPane = document.getElementById("sidebar-trash-pane") as HTMLDivElement | null;
const sidebarSessionsHost = document.getElementById("sidebar-sessions") as HTMLDivElement | null;
const sidebarTrashBtn = document.getElementById("sidebar-trash-btn") as HTMLButtonElement | null;
const sidebarModeTabs = Array.from(
	document.querySelectorAll(".sidebar-mode-tab"),
) as HTMLButtonElement[];
const usagePlanNameEl = document.getElementById(
	"usage-plan-name",
) as HTMLParagraphElement | null;
const usagePlanMetaEl = document.getElementById(
	"usage-plan-meta",
) as HTMLParagraphElement | null;
const usageResetNoteEl = document.getElementById(
	"usage-reset-note",
) as HTMLParagraphElement | null;
const usageUpgradeBtn = document.getElementById(
	"usage-upgrade-btn",
) as HTMLButtonElement | null;
const usageRefreshBtn = document.getElementById(
	"usage-refresh-btn",
) as HTMLButtonElement | null;
const previewTier = document.getElementById(
	"usage-panel-tier"
) as HTMLSpanElement;
let modal: declarations["iInstance"]["iModal"];
let upgradeModal: declarations["iInstance"]["iModal"];
let editModal: declarations["iInstance"]["iModal"];
let customToolModal: declarations["iInstance"]["iModal"];
let activeSidebarMode: "chats" | "media" = "chats";

function isMediaLibraryAvailable(): boolean {
	return !!currentAuthSession?.isAuthenticated;
}

function updateMediaLibraryVisibility(): void {
	const mediaTab = sidebarModeTabs.find((tab) => tab.dataset.sidebarMode === "media") || null;
	const trashBtn = sidebarTrashBtn;
	const enabled = isMediaLibraryAvailable();
	if (mediaTab) {
		mediaTab.classList.toggle("hidden", !enabled);
		mediaTab.disabled = !enabled;
	}
	if (trashBtn) {
		trashBtn.classList.toggle("hidden", !enabled);
		trashBtn.disabled = !enabled;
	}
	if (!enabled && activeSidebarMode === "media") {
		if (sidebarChatPane) { sidebarChatPane.style.display = ""; sidebarChatPane.classList.remove("hidden"); }
		if (sidebarMediaPane) { sidebarMediaPane.style.display = "none"; sidebarMediaPane.classList.add("hidden"); }
		if (sidebarTrashPane) { sidebarTrashPane.style.display = "none"; sidebarTrashPane.classList.add("hidden"); }
		sidebarSessionsHost?.classList.remove("trash-open");
		activeSidebarMode = "chats";
		sidebarModeTabs.forEach((tab) => {
			tab.classList.toggle("active", tab.dataset.sidebarMode === "chats");
		});
	}
}

function setupSidebarModeTabs(): void {
	const showPane = (pane: HTMLDivElement | null, visible: boolean) => {
		if (!pane) return;
		pane.style.display = visible ? "" : "none";
		pane.classList.toggle("hidden", !visible);
	};

	const applyMode = (mode: "chats" | "media" | "trash") => {
		if (mode !== "chats" && !isMediaLibraryAvailable()) {
			showNotification({ type: "info", message: "Sign in to use the Media Library." });
			mode = "chats";
		}
		if (mode !== "trash") activeSidebarMode = mode as "chats" | "media";
		sidebarModeTabs.forEach((tab) => {
			tab.classList.toggle("active", tab.dataset.sidebarMode === mode);
		});
		showPane(sidebarChatPane, mode === "chats");
		showPane(sidebarMediaPane, mode === "media");
		showPane(sidebarTrashPane, mode === "trash");
		if (mode === "media") void Promise.resolve().then(() => initMediaLibrary());
		if (mode === "trash") void openMediaTrashOverlay();
	};
	sidebarModeTabs.forEach((tab) => {
		tab.addEventListener("click", () => {
			applyMode(tab.dataset.sidebarMode === "media" ? "media" : "chats");
		});
	});
	sidebarTrashBtn?.addEventListener("click", () => {
		if (!isMediaLibraryAvailable()) return;
		applyMode("trash");
	});
	document.getElementById("sidebar-trash-back")?.addEventListener("click", () => {
		applyMode(activeSidebarMode);
	});
	updateMediaLibraryVisibility();
}

const urlParams = new URLSearchParams(window.location.search);
const isSnipMode = urlParams.get("snip") === "1";
const requestedLocalModel = urlParams.get("model");
const forceLightning = isSnipMode || (urlParams.get("lightning") === "1" && !requestedLocalModel);

if (isSnipMode) {
	document.documentElement.classList.add("snip-mode");
	document.body.classList.add("snip-mode");
}

toolSettings.initializeSettings();
let currentToolSettings = toolSettings.getSettings();
let searchEnabled = currentToolSettings.webSearch;
let searchEngine: Array<string> = currentToolSettings.searchEngines;
let imgEnabled = currentToolSettings.imageGen;
let videoEnabled = currentToolSettings.videoGen;
let audioEnabled = currentToolSettings.audioGen;
let presentationEnabled = currentToolSettings.presentationGen;
let enabledCustomToolIds: string[] = currentToolSettings.customToolIds || [];
let cachedCustomTools: CustomToolManifest[] = [];
let cachedCustomToolRegistryRecords: CustomToolRegistryRecord[] = [];
let cachedMyUploadedRegistryRecords: CustomToolRegistryRecord[] = [];
let sessions = {};
let sessionSortOrder: string[] | null = null;
let currentSessionId = null;
let activeToolSessionId: string | null = null;

function findSessionIdByRef(sessionRef: any): string | null {
	if (!sessionRef || typeof sessionRef !== "object") return null;
	for (const [sessionId, value] of Object.entries(sessions || {})) {
		if (value === sessionRef) return sessionId;
	}
	return null;
}

const LIGHTNING_MODEL_DISPLAY = "@InferencePort/Lightning-Text-v2";
const LIGHTNING_MODEL_VALUE = "lightning";
const LIGHTNING_CLIENT_URL = "lightning";
const LIGHTNING_ENABLED_KEY = "lightning_enabled";
// An explicitly selected installed model takes precedence over the saved cloud setting.
let lightningEnabled = requestedLocalModel ? false : (forceLightning ? true : readLightningSetting());
const assetObjectUrlCache = new Map<string, string>();

// Centralized cache key parser. Expected format: "<type>:<assetId>"
// where assetId itself may contain colons.
function getAssetIdFromObjectUrlCacheKey(cacheKey: string): string | null {
	const colonIdx = cacheKey.indexOf(":");
	if (colonIdx === -1) return null;
	return cacheKey.slice(colonIdx + 1) || null;
}
const IMAGE_MODE_OPTIONS = ["auto", "fantasy", "realistic"];
const VIDEO_RATIO_OPTIONS = ["3:2", "2:3", "1:1"];
const VIDEO_MODE_OPTIONS = ["normal", "fun"];
const DEFAULT_VIDEO_DURATION = 5;
const liveToolBubbles = new Map<string, HTMLDivElement>();
type PlanKey = "free" | "light" | "core" | "creator" | "professional";
const PLAN_ORDER: PlanKey[] = [
	"free",
	"light",
	"core",
	"creator",
	"professional",
];
export const PLAN_DISPLAY_NAMES: Record<PlanKey, string> = {
	free: "Free Tier",
	light: "InferencePort AI Light",
	core: "InferencePort AI Core",
	creator: "InferencePort AI Creator",
	professional: "InferencePort AI Professional",
};
const EMPTY_PLAN_LIMITS: AuthTierLimits = {
	cloudChatDaily: null,
	imagesDaily: null,
	videosDaily: null,
	audioWeekly: null,
};
export const PLAN_LIMITS: Record<PlanKey, AuthTierLimits> = {
	free: { ...EMPTY_PLAN_LIMITS },
	light: { ...EMPTY_PLAN_LIMITS },
	core: { ...EMPTY_PLAN_LIMITS },
	creator: { ...EMPTY_PLAN_LIMITS },
	professional: { ...EMPTY_PLAN_LIMITS },
};
const LIMIT_COPY = {
	cloudChatDaily: { label: "Cloud chat", period: "today" },
	imagesDaily: { label: "Image generation", period: "today" },
	videosDaily: { label: "Video generation", period: "today" },
	audioWeekly: { label: "Audio generation", period: "this week" },
} as const;
const USAGE_STORAGE_PREFIX = "inferenceport-usage-v1";
const UPGRADE_INTENT_STORAGE_KEY = "inferenceport:upgrade-intent-target";
const UPGRADE_SETTINGS_TARGET = "settings.html#upgrade";
const USAGE_UI_MAP = {
	cloudChatDaily: {
		valueId: "usage-cloud-value",
		fillId: "usage-cloud-fill",
	},
	imagesDaily: {
		valueId: "usage-image-value",
		fillId: "usage-image-fill",
	},
	videosDaily: {
		valueId: "usage-video-value",
		fillId: "usage-video-fill",
	},
	audioWeekly: {
		valueId: "usage-audio-value",
		fillId: "usage-audio-fill",
	},
} as const;
let usageStorageKey = `${USAGE_STORAGE_PREFIX}:guest`;
let currentPlanKey: PlanKey = "free";
let currentPlanName = PLAN_DISPLAY_NAMES.free;
let currentPlanPaid = false;
let currentAuthSession: AuthSessionView | null = null;
let authSessionResolved = false;
let lastTierLookupError: string | null = null;
let subscriptionTiers: AuthSubscriptionTier[] = [];
let currentTierConfig: AuthTierConfig | null = null;
let usageState = {
	dayKey: "",
	weekKey: "",
	cloudChatDaily: 0,
	imagesDaily: 0,
	videosDaily: 0,
	audioWeekly: 0,
};
let usageSyncSource: "local" | "server" = "local";
let usageSyncedAt: string | null = null;
let lastUsageLookupError: string | null = null;
let usageSyncTimer: ReturnType<typeof setTimeout> | null = null;

type ToggleSwitchElement = HTMLElement & {
	checked: boolean;
};

function readLightningSetting(): boolean {
	try {
		if (localStorage.getItem(LIGHTNING_ENABLED_KEY) === "false") {
			return false;
		} else return true;
	} catch (e) {
		showNotification({
			message: "Could not read Lightning setting. Defaulting to enabled.",
			type: "warning",
		});
		return true;
	}
}

function getLocalDayKey(date: Date = new Date()): string {
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

function getIsoWeekKey(date: Date = new Date()): string {
	const temp = new Date(date.getTime());
	temp.setHours(0, 0, 0, 0);
	temp.setDate(temp.getDate() + 3 - ((temp.getDay() + 6) % 7));
	const weekOne = new Date(temp.getFullYear(), 0, 4);
	const weekNumber =
		1 +
		Math.round(
			((temp.getTime() - weekOne.getTime()) / 86400000 -
				3 +
				((weekOne.getDay() + 6) % 7)) /
				7,
		);
	return `${temp.getFullYear()}-W${String(weekNumber).padStart(2, "0")}`;
}

function createDefaultUsageState() {
	return {
		dayKey: getLocalDayKey(),
		weekKey: getIsoWeekKey(),
		cloudChatDaily: 0,
		imagesDaily: 0,
		videosDaily: 0,
		audioWeekly: 0,
	};
}

function getUsageStorageKeyForUser(userId?: string | null): string {
	return `${USAGE_STORAGE_PREFIX}:${userId || "guest"}`;
}

function isKnownPlanKey(value: string): value is PlanKey {
	return (
		value === "free" ||
		value === "light" ||
		value === "core" ||
		value === "creator" ||
		value === "professional"
	);
}

function normalizePlanKey(planName: string): PlanKey {
	return normalizeUpgradePlanKey(planName) as PlanKey;
}

function applyTierConfig(tierConfig: AuthTierConfig | null | undefined): void {
	if (!tierConfig || !Array.isArray(tierConfig.plans)) return;
	currentTierConfig = tierConfig;
	const orderedKeys: PlanKey[] = [];
	tierConfig.plans
		.slice()
		.sort((a, b) => a.order - b.order)
		.forEach((plan) => {
			const key = (plan.key || "").toLowerCase();
			if (!isKnownPlanKey(key)) return;
			if (!orderedKeys.includes(key)) orderedKeys.push(key);
			if (typeof plan.name === "string" && plan.name.trim()) {
				PLAN_DISPLAY_NAMES[key] = plan.name.trim();
			}
			PLAN_LIMITS[key] = {
				cloudChatDaily:
					typeof plan.limits?.cloudChatDaily === "number"
						? plan.limits.cloudChatDaily
						: null,
				imagesDaily:
					typeof plan.limits?.imagesDaily === "number"
						? plan.limits.imagesDaily
						: null,
				videosDaily:
					typeof plan.limits?.videosDaily === "number"
						? plan.limits.videosDaily
						: null,
				audioWeekly:
					typeof plan.limits?.audioWeekly === "number"
						? plan.limits.audioWeekly
						: null,
			};
		});

	if (orderedKeys.length > 0) {
		const missing = (["free", "light", "core", "creator", "professional"] as PlanKey[]).filter(
			(key) => !orderedKeys.includes(key),
		);
		PLAN_ORDER.splice(0, PLAN_ORDER.length, ...orderedKeys, ...missing);
	}
}

function getPaidTiersFromConfig(
	tierConfig: AuthTierConfig | null | undefined,
): AuthSubscriptionTier[] {
	if (!tierConfig || !Array.isArray(tierConfig.plans)) return [];
	const defaultKey = normalizePlanKey(tierConfig.defaultPlanKey || "free");
	return tierConfig.plans
		.filter((plan) => normalizePlanKey(plan.key) !== defaultKey)
		.map((plan) => ({
			key: plan.key,
			name: plan.name,
			url: plan.url,
			price: plan.price,
			limits: plan.limits,
		}));
}

function getActivePlanLimits() {
	return PLAN_LIMITS[currentPlanKey];
}

function pruneUsageState() {
	if (usageSyncSource === "server") {
		return;
	}
	const dayKey = getLocalDayKey();
	const weekKey = getIsoWeekKey();
	if (usageState.dayKey !== dayKey) {
		usageState.dayKey = dayKey;
		usageState.cloudChatDaily = 0;
		usageState.imagesDaily = 0;
		usageState.videosDaily = 0;
	}
	if (usageState.weekKey !== weekKey) {
		usageState.weekKey = weekKey;
		usageState.audioWeekly = 0;
	}
}

function saveUsageState() {
	try {
		pruneUsageState();
		localStorage.setItem(usageStorageKey, JSON.stringify(usageState));
	} catch (e) {
		void 0;
	}
}

function loadUsageStateForUser(userId?: string | null) {
	usageStorageKey = getUsageStorageKeyForUser(userId);
	let nextState = createDefaultUsageState();

	try {
		const raw = localStorage.getItem(usageStorageKey);
		if (raw) {
			const parsed = JSON.parse(raw);
			nextState = {
				...nextState,
				...(parsed && typeof parsed === "object" ? parsed : {}),
			};
		}
	} catch (e) {
		void 0;
	}

	usageState = {
		dayKey:
			typeof nextState.dayKey === "string" && nextState.dayKey
				? nextState.dayKey
				: getLocalDayKey(),
		weekKey:
			typeof nextState.weekKey === "string" && nextState.weekKey
				? nextState.weekKey
				: getIsoWeekKey(),
		cloudChatDaily: Number.isFinite(Number(nextState.cloudChatDaily))
			? Math.max(0, Number(nextState.cloudChatDaily))
			: 0,
		imagesDaily: Number.isFinite(Number(nextState.imagesDaily))
			? Math.max(0, Number(nextState.imagesDaily))
			: 0,
		videosDaily: Number.isFinite(Number(nextState.videosDaily))
			? Math.max(0, Number(nextState.videosDaily))
			: 0,
		audioWeekly: Number.isFinite(Number(nextState.audioWeekly))
			? Math.max(0, Number(nextState.audioWeekly))
			: 0,
	};

	pruneUsageState();
	usageSyncSource = "local";
	usageSyncedAt = null;
	lastUsageLookupError = null;
	saveUsageState();
	renderUsagePanel();
}

function toFiniteRatio(used: number, limit: number): number {
	if (!Number.isFinite(limit) || limit <= 0) return 0;
	return Math.min(1, Math.max(0, used / limit));
}

function formatUsageMetric(
	kind: keyof typeof LIMIT_COPY,
	used: number,
	limit: number | null,
) {
	const copy = LIMIT_COPY[kind];
	if (limit == null) {
		return `${used} used ${copy.period} • Unlimited`;
	}
	return `${Math.min(used, limit)} / ${limit} ${copy.period}`;
}

function updateUsageRow(
	kind: keyof typeof LIMIT_COPY,
	used: number,
	limit: number | null,
) {
	const map = USAGE_UI_MAP[kind];
	const valueEl = document.getElementById(map.valueId);
	const fillEl = document.getElementById(map.fillId) as HTMLDivElement | null;
	if (valueEl) {
		valueEl.textContent = formatUsageMetric(kind, used, limit);
	}
	if (!fillEl) return;

	fillEl.classList.remove("is-warning", "is-danger", "is-unlimited");
	if (limit == null) {
		fillEl.classList.add("is-unlimited");
		fillEl.style.width = "100%";
		return;
	}

	const ratio = toFiniteRatio(used, limit);
	fillEl.style.width = `${Math.round(ratio * 100)}%`;
	if (ratio >= 1) {
		fillEl.classList.add("is-danger");
	} else if (ratio >= 0.75) {
		fillEl.classList.add("is-warning");
	}
}

function renderUsagePanel() {
	pruneUsageState();
	const limits = getActivePlanLimits();
	if (usagePlanNameEl) usagePlanNameEl.textContent = currentPlanName;
	if (usagePlanMetaEl) {
		const paidText = currentPlanPaid
			? "Paid subscription active."
			: "No paid subscription detected. Free plan limits apply.";
		const errorText = lastTierLookupError
			? ` ${lastTierLookupError}`
			: "";
		const usageErrorText = lastUsageLookupError
			? ` ${lastUsageLookupError}`
			: "";
		usagePlanMetaEl.textContent = `${paidText}${errorText}${usageErrorText}`;
	}
	if (usageResetNoteEl) {
		const syncTimeText = usageSyncedAt
			? new Date(usageSyncedAt).toLocaleTimeString()
			: "not synced yet";
		if (usageSyncSource === "server") {
			usageResetNoteEl.textContent =
				`Server usage windows: day ${usageState.dayKey || "unknown"}, week ${usageState.weekKey || "unknown"} (synced ${syncTimeText}).`;
		} else {
			usageResetNoteEl.textContent =
				`Local estimate windows: day ${usageState.dayKey}, week ${usageState.weekKey}.`;
		}
	}

	updateUsageRow(
		"cloudChatDaily",
		usageState.cloudChatDaily,
		limits.cloudChatDaily,
	);
	updateUsageRow("imagesDaily", usageState.imagesDaily, limits.imagesDaily);
	updateUsageRow("videosDaily", usageState.videosDaily, limits.videosDaily);
	updateUsageRow("audioWeekly", usageState.audioWeekly, limits.audioWeekly);
}

function canConsumeUsage(kind: keyof typeof LIMIT_COPY): boolean {
	pruneUsageState();
	const limit = getActivePlanLimits()[kind];
	if (limit == null) return true;
	return usageState[kind] < limit;
}

function bumpUsage(kind: keyof typeof LIMIT_COPY, amount = 1) {
	pruneUsageState();
	usageState[kind] += amount;
	usageSyncSource = "local";
	saveUsageState();
	renderUsagePanel();
	scheduleUsageSync();
}

function isCloudRequest(model: string, clientUrl?: string): boolean {
	return (
		lightningEnabled ||
		model === LIGHTNING_MODEL_VALUE ||
		clientUrl === LIGHTNING_CLIENT_URL
	);
}

async function shouldBlockCloudSubmission(): Promise<boolean> {
	if (currentAuthSession?.isAuthenticated) return false;
	if (authSessionResolved) return true;
	try {
		const auth = await window.auth.getSession();
		currentAuthSession = auth?.session ?? null;
		authSessionResolved = true;
		return !currentAuthSession?.isAuthenticated;
	} catch {
		// Could not resolve the session (e.g., offline/airgapped). Only a
		// confirmed unauthenticated session should block cloud use, so do not
		// lock the user out here.
		return false;
	}
}

function getTierPrice(name: string): string | null {
	const match = subscriptionTiers.find(
		(tier) => normalizePlanKey((tier.key as string) || tier.name) === normalizePlanKey(name),
	);
	if (!match?.price) return null;
	return `$${match.price}/mo`;
}

function getSortedTierCatalog(): AuthSubscriptionTier[] {
	if (!Array.isArray(subscriptionTiers)) return [];
	const weight = new Map(PLAN_ORDER.map((plan, index) => [plan, index]));
	return [...subscriptionTiers].sort((a, b) => {
		const aWeight =
			weight.get(normalizePlanKey((a.key as string) || a.name)) ?? 999;
		const bWeight =
			weight.get(normalizePlanKey((b.key as string) || b.name)) ?? 999;
		return aWeight - bWeight;
	});
}

function getRecommendedUpgradePlan(
	kind: keyof typeof LIMIT_COPY,
): PlanKey | null {
	const currentIndex = PLAN_ORDER.indexOf(currentPlanKey);
	for (let i = Math.max(currentIndex + 1, 0); i < PLAN_ORDER.length; i++) {
		const candidate = PLAN_ORDER[i];
		if (!candidate) continue;
		if (PLAN_LIMITS[candidate][kind] == null) return candidate;
		const currentLimit = PLAN_LIMITS[candidate][kind];
		if (typeof currentLimit === "number") return candidate;
	}
	return null;
}

function rememberUpgradeIntent(target: string = UPGRADE_SETTINGS_TARGET): void {
	try {
		localStorage.setItem(UPGRADE_INTENT_STORAGE_KEY, target);
	} catch (e) {
		void 0;
	}
}

function openBillingPortal(): void {
	void window.utils.web_open(BILLING_PORTAL_URL);
}

function openUpgradeRequiresAccountDialog(kind: keyof typeof LIMIT_COPY) {
	const copy = LIMIT_COPY[kind];
	upgradeModal.open({
		html: `
			<h3>${escapeHtml(copy.label)} upgrade requires an account</h3>
			<p style="opacity:.82;margin:8px 0 10px;">
				Sign in or create an account first, then choose a paid plan.
			</p>
		`,
		actions: [
			{
				id: "upgrade-account-signin",
				label: "Sign In",
				onClick: () => {
					upgradeModal.close();
					rememberUpgradeIntent(UPGRADE_SETTINGS_TARGET);
					const params = new URLSearchParams();
					params.set("upgrade", "1");
					params.set("mode", "signin");
					params.set("next", UPGRADE_SETTINGS_TARGET);
					window.location.href = `../auth.html?${params.toString()}`;
				},
			},
			{
				id: "upgrade-account-signup",
				label: "Create Account",
				onClick: () => {
					upgradeModal.close();
					rememberUpgradeIntent(UPGRADE_SETTINGS_TARGET);
					const params = new URLSearchParams();
					params.set("upgrade", "1");
					params.set("mode", "signup");
					params.set("next", UPGRADE_SETTINGS_TARGET);
					window.location.href = `../auth.html?${params.toString()}`;
				},
			},
			{
				id: "upgrade-account-close",
				label: "Close",
				onClick: () => upgradeModal.close(),
			},
		],
	});
	const versionInput = document.getElementById("edit-tool-version") as HTMLInputElement | null;
	versionInput?.addEventListener("input", () => {
		allowSemverBypass = false;
		const warning = document.getElementById("edit-tool-semver-warning");
		if (warning) warning.textContent = "";
	});
}

async function openUpgradeDialog(kind: keyof typeof LIMIT_COPY) {
	await refreshSubscriptionData(true);
	if (!currentAuthSession?.isAuthenticated) {
		openUpgradeRequiresAccountDialog(kind);
		return;
	}
	const recommended = getRecommendedUpgradePlan(kind);
	const tiers = getSortedTierCatalog();
	const plansToShow =
		tiers.length > 0
			? tiers
			: PLAN_ORDER.filter((plan) => plan !== "free").map((plan) => ({
					key: plan,
					name: PLAN_DISPLAY_NAMES[plan],
					url: "",
					price: "",
				}));

	const planCards = buildUpgradePlanCards(plansToShow, {
		currentPlanKey,
		recommendedPlanKey: recommended,
		allowDirectCheckout: currentPlanKey === "free",
	});

	const copy = LIMIT_COPY[kind];
	upgradeModal.open({
		html: `
			<h3>${escapeHtml(copy.label)} limit reached</h3>
			<div class="subscription-upgrade-layout">
				<p class="subscription-current-plan">
					Current plan: <strong>${escapeHtml(currentPlanName)}</strong>${getTierPrice(currentPlanName) ? ` (${escapeHtml(getTierPrice(currentPlanName) || "")})` : ""}.
				</p>
				<p class="subscription-upgrade-copy">
					${currentPlanKey === "free"
						? `Upgrade to continue ${escapeHtml(copy.label.toLowerCase())} beyond your ${escapeHtml(copy.period)} quota.`
						: `Compare the available plan benefits below, then use the Billing Portal to change your subscription in Stripe and restore more ${escapeHtml(copy.label.toLowerCase())}.`}
				</p>
				<div class="subscription-plan-grid">
					${planCards}
				</div>
			</div>
		`,
		actions: [
			...(currentPlanKey === "free"
				? []
				: [
						{
							id: "open-upgrade-billing-portal",
							label: "Open Billing Portal",
							onClick: () => openBillingPortal(),
						},
					]),
			{
				id: "close-upgrade-dialog",
				label: "Close",
				onClick: () => upgradeModal.close(),
			},
		],
	});
}

function notifyLimitReached(kind: keyof typeof LIMIT_COPY) {
	const copy = LIMIT_COPY[kind];
	showNotification({
		message: `${copy.label} limit reached for ${currentPlanName}.`,
		type: "warning",
		actions: [
			{
				label: "Upgrade Plan",
				onClick: () => void openUpgradeDialog(kind),
			},
		],
	});
}

function enforceLimit(kind: keyof typeof LIMIT_COPY): boolean {
	if (canConsumeUsage(kind)) return true;
	notifyLimitReached(kind);
	renderUsagePanel();
	return false;
}

function getPlanNameFromSubscription(info: AuthSubscriptionInfo): string {
	applyTierConfig(info?.tierConfig);
	if (typeof info?.planKey === "string" && info.planKey.trim()) {
		const key = normalizePlanKey(info.planKey);
		return PLAN_DISPLAY_NAMES[key];
	}
	if (typeof info?.planName === "string" && info.planName.trim()) {
		const key = normalizePlanKey(info.planName);
		return PLAN_DISPLAY_NAMES[key];
	}
	return PLAN_DISPLAY_NAMES.free;
}

function applyUsageData(usage: AuthUsageInfo | null | undefined): boolean {
	if (!usage?.metrics) return false;
	if (typeof usage.planKey === "string" && usage.planKey.trim()) {
		currentPlanKey = normalizePlanKey(usage.planKey);
	}
	if (typeof usage.planName === "string" && usage.planName.trim()) {
		currentPlanName = usage.planName.trim();
	}
	const defaultPlanKey = normalizePlanKey(
		currentTierConfig?.defaultPlanKey || "free",
	);
	currentPlanPaid = currentPlanKey !== defaultPlanKey;

	const metrics = usage.metrics;
	const cloud = metrics.cloudChatDaily;
	const images = metrics.imagesDaily;
	const videos = metrics.videosDaily;
	const audio = metrics.audioWeekly;
	if (!cloud || !images || !videos || !audio) return false;

	usageState = {
		dayKey:
			typeof cloud.window === "string" && cloud.window.trim().length > 0
				? cloud.window.trim()
				: getLocalDayKey(),
		weekKey:
			typeof audio.window === "string" && audio.window.trim().length > 0
				? audio.window.trim()
				: getIsoWeekKey(),
		cloudChatDaily: Math.max(0, Number(cloud.used) || 0),
		imagesDaily: Math.max(0, Number(images.used) || 0),
		videosDaily: Math.max(0, Number(videos.used) || 0),
		audioWeekly: Math.max(0, Number(audio.used) || 0),
	};
	usageSyncSource = "server";
	usageSyncedAt =
		typeof usage.generatedAt === "string" && usage.generatedAt.trim()
			? usage.generatedAt
			: new Date().toISOString();
	lastUsageLookupError = usage.error ? `(${usage.error})` : null;
	saveUsageState();
	return true;
}

async function syncUsageFromServer(renderAfter = true): Promise<void> {
	try {
		const usage = await window.auth.getUsage();
		const applied = applyUsageData(usage);
		if (!applied) {
			usageSyncSource = "local";
			lastUsageLookupError = "(Usage sync unavailable)";
		}
	} catch (err) {
		usageSyncSource = "local";
		lastUsageLookupError = "(Usage sync unavailable)";
		console.warn("Usage fetch failed:", err);
	} finally {
		if (renderAfter) renderUsagePanel();
	}
}

function scheduleUsageSync(delayMs = 1500): void {
	if (usageSyncTimer) {
		clearTimeout(usageSyncTimer);
	}
	usageSyncTimer = setTimeout(() => {
		usageSyncTimer = null;
		void syncUsageFromServer();
	}, delayMs);
}

async function refreshSubscriptionData(force = false) {
	if (!force && !currentAuthSession?.isAuthenticated) {
		try {
			applyTierConfig(await window.auth.getTierConfig());
			subscriptionTiers = getPaidTiersFromConfig(currentTierConfig);
		} catch (_e) {
			void 0;
		}
		currentPlanKey = "free";
		currentPlanName = PLAN_DISPLAY_NAMES.free;
		currentPlanPaid = false;
		lastTierLookupError = null;
		await syncUsageFromServer(false);
		renderUsagePanel();
		return;
	}

	try {
		const info = await window.auth.getSubscriptionInfo();
		applyTierConfig(info?.tierConfig);
		const planName = getPlanNameFromSubscription(info);
		currentPlanKey =
			typeof info?.planKey === "string" && info.planKey.trim()
				? normalizePlanKey(info.planKey)
				: normalizePlanKey(planName);
		currentPlanName = planName;
		const defaultPlanKey = normalizePlanKey(
			info?.tierConfig?.defaultPlanKey || "free",
		);
		currentPlanPaid = currentPlanKey !== defaultPlanKey;
		if (typeof info?.isPaid === "boolean") {
			currentPlanPaid = Boolean(
				info.isPaid && currentPlanKey !== defaultPlanKey,
			);
		}
		subscriptionTiers = Array.isArray(info?.tiers)
			? info.tiers
			: getPaidTiersFromConfig(info?.tierConfig);
		lastTierLookupError = info?.error ? `(${info.error})` : null;
	} catch (err: any) {
		currentPlanKey = "free";
		currentPlanName = PLAN_DISPLAY_NAMES.free;
		currentPlanPaid = false;
		lastTierLookupError = "(Subscription lookup unavailable)";
		console.warn("Subscription fetch failed:", err);
	} finally {
		previewTier.textContent = currentPlanName;
	}

	await syncUsageFromServer(false);
	renderUsagePanel();
}

function collectUsedAssetIds(sessions: any): Set<string> {
	const used = new Set<string>();
	const isAssetId = (value: string): boolean => {
		const v = value.trim();
		return (
			v.length > 0 &&
			!v.startsWith("data:") &&
			!v.startsWith("blob:") &&
			!v.startsWith("http://") &&
			!v.startsWith("https://")
		);
	};

	for (const session of Object.values(sessions)) {
		const flatHistory = getSessionFlatHistory(session);
		for (const msg of flatHistory) {
			if (!msg?.content) continue;

			if (msg.role === "image" || msg.role === "video" || msg.role === "audio" || msg.role === "file") {
				if (typeof msg.content === "string" && isAssetId(msg.content)) {
					used.add(msg.content);
					continue;
				}
				if (msg.content && typeof msg.content === "object") {
					const assetId =
						typeof msg.content.assetId === "string"
							? msg.content.assetId.trim()
							: typeof msg.content.id === "string"
								? msg.content.id.trim()
								: "";
					if (assetId && isAssetId(assetId)) used.add(assetId);
				}
			}
		}
	}

	return used;
}

function syncLightningToggles(enabled: boolean): void {
	if (lightningToggleTop && lightningToggleTop.checked !== enabled) {
		lightningToggleTop.checked = enabled;
	}
	if (lightningToggleSidebar && lightningToggleSidebar.checked !== enabled) {
		lightningToggleSidebar.checked = enabled;
	}
	if (lightningToggleStatus && lightningToggleStatus.checked !== enabled) {
		lightningToggleStatus.checked = enabled;
	}
}

function applyLightningState(): void {
	syncLightningToggles(lightningEnabled);
    sidebarControls?.classList.toggle("lightning-enabled", lightningEnabled);
    lightningModeBanner?.classList.toggle("is-active", lightningEnabled);
    if (lightningModeDescription) {
        lightningModeDescription.textContent = orgLightningBlocked
            ? "Unavailable · managed by your organization"
            : lightningEnabled
                ? "On · Cloud Text v2"
                : "Off · Local models";
    }
	if (hostSelect) hostSelect.disabled = lightningEnabled;
	modelSelect.disabled = lightningEnabled;
	void setTitle();
}

/** True when the signed-in member's organization only allows local models in the app. */
let orgLightningBlocked = false;

function applyOrgLightningPolicy(view: OrgPolicyView | null): void {
	const blocked = Boolean(view?.managed && view.policy.lightning === "local_only");
	orgLightningBlocked = blocked;
	const reason = blocked
		? `${view?.activeName ?? "Your organization"} only allows local models in the app.`
		: "";
	[lightningToggleTop, lightningToggleSidebar, lightningToggleStatus].forEach(
		(toggle) => {
			if (!toggle) return;
			toggle.disabled = blocked || forceLightning;
			if (blocked) toggle.title = reason;
			else toggle.removeAttribute("title");
			toggle.closest<HTMLElement>(".lightning-toggle-inline")?.classList.toggle("org-locked", blocked);
		},
	);
	if (blocked && lightningEnabled) {
		lightningEnabled = false;
		try {
			localStorage.setItem(LIGHTNING_ENABLED_KEY, "false");
		} catch (e) {
			void 0;
		}
		void setToolSupport();
		setVisionSupport();
		showNotification({ type: "info", message: reason });
	}
    applyLightningState();
}

function setLightningEnabled(enabled: boolean): void {
	if (orgLightningBlocked && enabled) {
		syncLightningToggles(false);
		showNotification({ type: "info", message: "Your organization only allows local models in the app." });
		return;
	}
	if (forceLightning) {
		lightningEnabled = true;
		applyLightningState();
		return;
	}
	lightningEnabled = enabled;
	try {
		localStorage.setItem(LIGHTNING_ENABLED_KEY, String(enabled));
	} catch (e) {
		void 0;
	}
	applyLightningState();
	void setToolSupport();
	setVisionSupport();
}

function initLightningToggleEvents(): void {
	if (forceLightning) {
		syncLightningToggles(true);
		[lightningToggleTop, lightningToggleSidebar, lightningToggleStatus].forEach(
			(toggle) => {
				if (!toggle) return;
				toggle.checked = true;
                toggle.disabled = true;
				toggle.setAttribute("aria-disabled", "true");
				toggle.setAttribute("tabindex", "-1");
			},
		);
		applyLightningState();
		return;
	}
	[lightningToggleTop, lightningToggleSidebar, lightningToggleStatus].forEach(
		(toggle) => {
			toggle?.addEventListener("change", () => {
				setLightningEnabled(Boolean(toggle.checked));
			});
		},
	);
	applyLightningState();
}

function setWelcomeMode(enabled: boolean): void {
	if (!chatPanel) return;
	chatPanel.classList.toggle("welcome-mode", enabled);
	if (welcomeHero) {
		welcomeHero.setAttribute("aria-hidden", String(!enabled));
	}
	if (welcomeCards) {
		welcomeCards.setAttribute("aria-hidden", String(!enabled));
	}
}

function initWelcomeCards(): void {
	if (!welcomeCards) return;

	welcomeCards
		.querySelectorAll<HTMLButtonElement>(".welcome-card")
		.forEach((card) => {
			card.addEventListener("click", () => {
				const prompt =
					card.dataset.prompt || card.textContent?.trim() || "";

				textarea.value = prompt;
				typingBar.classList.remove("empty");
				updateTextareaState();
				textarea.focus();
			});
		});
}

document.addEventListener("DOMContentLoaded", () => {
	installExternalUrlHandler();
	modal = new window.ic.iModal(
		"global-modal",
		undefined,
		undefined,
		true,
		false,
	);
	editModal = new window.ic.iModal(
		"edit-modal",
		undefined,
		undefined,
		false,
		false,
	);
	upgradeModal = new window.ic.iModal(
		"upgrade-modal",
		700,
		undefined,
		false,
		false,
	);
	customToolModal = new window.ic.iModal(
		"custom-tool-modal",
		700,
		undefined,
		true,
		false,
	);
	const deepLinkedToolId = urlParams.get("tool") || "";
	if (deepLinkedToolId) {
		requestAnimationFrame(() => {
			openImportCustomToolModal(deepLinkedToolId);
		});
	}
	initWelcomeCards();
	initLightningToggleEvents();
	void loadOrgPolicy().then(applyOrgLightningPolicy);
	onOrgPolicyChange(applyOrgLightningPolicy);
	loadUsageStateForUser(null);
	renderUsagePanel();
	usageUpgradeBtn?.addEventListener("click", () => {
		void openUpgradeDialog("cloudChatDaily");
	});
	usageRefreshBtn?.addEventListener("click", () => {
		void refreshSubscriptionData(true);
	});
	// Create SVG side panel
	const svgSidePanel = document.createElement("div");
	svgSidePanel.id = "svg-side-panel";
	svgSidePanel.style.position = "fixed";
	svgSidePanel.style.right = "0";
	svgSidePanel.style.top = "0";
	svgSidePanel.style.width = "300px";
	svgSidePanel.style.height = "100%";
	svgSidePanel.style.background = "var(--bg-light)";
	svgSidePanel.style.borderLeft = "1px solid var(--light-blue)";
	svgSidePanel.style.display = "none";
	svgSidePanel.style.zIndex = "1000";
	svgSidePanel.style.padding = "10px";
	svgSidePanel.style.overflow = "auto";
	svgSidePanel.style.resize = "horizontal";
	document.body.appendChild(svgSidePanel);
});
modelSelect?.addEventListener("change", () => {
	void setTitle();
	void setToolSupport();
	setVisionSupport();
});
interface RemoteHost {
	url: string;
	alias: string;
}

function stripAnsi(str: string): string {
	return str.replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "");
}

function normalizeModelIdForCapabilities(modelValue: string): string {
	return modelValue
		.replace(/^(?:hf\.co|huggingface\.co)\/[^/]+\//, "")
		.split(":")[0]
		.replace(/-gguf72$/i, "")
		.toLowerCase();
}

function isSyncEnabled() {
	try {
		return localStorage.getItem("sync_enabled") === "true";
	} catch (e) {
		return false;
	}
}

let modelsSupportsTools: string[] = [];
let toolNotice: string | null = null;
let modelsSupportsVision: string[] = [];
let visionNotice: string | null = null;
let toolsSupportedInUi = true;

function showToolsUnsupportedModal(): void {
	modal.open({
		html: `
			<h3>Tools Not Supported</h3>
			<p style="margin-top:10px; line-height:1.5;">${TOOLS_UNSUPPORTED_HTML}</p>
			<div style="margin-top:16px; display:flex; justify-content:flex-end; gap:8px;">
				<button id="tools-unsupported-close">Close</button>
			</div>
		`,
	});

	document.getElementById("tools-unsupported-close")?.addEventListener("click", () => {
		modal.close();
	});
}

async function setToolSupport() {
	if (lightningEnabled) {
		toolsSupportedInUi = true;
		searchEnabled = currentToolSettings.webSearch;
		imgEnabled = currentToolSettings.imageGen;
		videoEnabled = currentToolSettings.videoGen;
		audioEnabled = currentToolSettings.audioGen;
		presentationEnabled = currentToolSettings.presentationGen;
		enabledCustomToolIds = currentToolSettings.customToolIds || [];
		updateToolButtonActiveState();
		return;
	}

	if (
		modelsSupportsTools.includes(normalizeModelIdForCapabilities(modelSelect.value)) ||
		toolNotice
	) {
		toolsSupportedInUi = true;
		searchEnabled = currentToolSettings.webSearch;
		imgEnabled = currentToolSettings.imageGen;
		videoEnabled = currentToolSettings.videoGen;
		audioEnabled = currentToolSettings.audioGen;
		presentationEnabled = currentToolSettings.presentationGen;
		enabledCustomToolIds = currentToolSettings.customToolIds || [];
		updateToolButtonActiveState();
	} else {
		toolsSupportedInUi = false;
		searchEnabled = false;
		imgEnabled = false;
		videoEnabled = false;
		audioEnabled = false;
		presentationEnabled = false;
		enabledCustomToolIds = [];
		updateToolButtonActiveState();
	}
}

function modelSupportsToolsForRequest(modelName: string): boolean {
	if (modelName === LIGHTNING_MODEL_VALUE || lightningEnabled) return true;
	if (toolNotice) return true;
	return modelsSupportsTools.includes(normalizeModelIdForCapabilities(modelName));
}

function modelSupportsVisionForRequest(modelName: string): boolean {
	if (modelName === LIGHTNING_MODEL_VALUE || lightningEnabled) return true;
	return modelsSupportsVision.includes(normalizeModelIdForCapabilities(modelName));
}

function setVisionSupport(): void {
	enforceVisionAttachmentPolicy();
}

function enforceVisionAttachmentPolicy(): void {
	const modelValue = lightningEnabled ? LIGHTNING_MODEL_VALUE : modelSelect.value;
	const supportsVision = modelSupportsVisionForRequest(modelValue);
	if (supportsVision) return;

	const removedCount = attachedFiles.filter((f) => f.type === "image").length;
	if (!removedCount) return;

	attachedFiles = attachedFiles.filter((f) => f.type !== "image");
	renderFileIndicator();

	showNotification({
		message:
			`Removed ${removedCount} image attachment${removedCount === 1 ? "" : "s"} — the selected model does not support vision.`,
		type: "warning",
	});
}

let sessionProgress = 0;
let loaderVisible = false;

function showSessionProgress(): void {
	const loader = document.getElementById("session-loader") as HTMLDivElement;
	if (!loader) return;

	loader.classList.remove("hidden", "fading");
	loaderVisible = true;
}

function setSessionProgress(value: number): void {
	const bar = document.getElementById(
		"session-progress-bar",
	) as HTMLDivElement;
	if (!bar) return;

	const clamped = Math.min(100, Math.max(0, value));
	bar.style.width = `${clamped}%`;
}

async function hideSessionProgress(): void {
	if (!loaderVisible) return;

	const bar = document.getElementById(
		"session-progress-bar",
	) as HTMLDivElement;
	const loader = document.getElementById("session-loader") as HTMLDivElement;

	if (!loader) return;
	if (bar) bar.style.width = "100%";

	await new Promise((r) => setTimeout(r, 450));

	loader.classList.add("fading");

	setTimeout(() => {
		document.getElementById("app-root")?.classList.remove("hidden");
	}, 120);

	setTimeout(() => {
		loader.classList.add("hidden");
		loader.classList.remove("fading");
		loaderVisible = false;
	}, 300);
}

function openManageHostsDialog() {
	const remotes: RemoteHost[] = JSON.parse(
		localStorage.getItem("remote_hosts") || "[]",
	);

	let listHtml = "";

	if (remotes.length === 0) {
		listHtml = `<p style="opacity:.7">No remote hosts added.</p>`;
	} else {
		listHtml = remotes
			.map(
				(host, index) => `
            <div style="
                display:flex;
                justify-content:space-between;
                align-items:center;
                gap:10px;
                margin-bottom:8px;
                padding:8px;
                border-radius:6px;
                background:rgba(255,255,255,0.04);
            ">
                <span style="font-weight:600" title="${host.url}">
                    ${host.alias || host.url}
                </span>
                <button data-remove="${index}" style="max-width:100px">
                    Remove
                </button>
            </div>
        `,
			)
			.join("");
	}

	modal.open({
		html: `
            <h3>Manage Remote Hosts</h3>
            <div style="margin-top:12px">${listHtml}</div>
            <div style="margin-top:16px; display:flex; gap:8px;">
                <button id="add-host-btn">Add Host</button>
                <button id="close-hosts-btn">Close</button>
            </div>
        `,
	});

	document.querySelectorAll("[data-remove]").forEach((btn) => {
		btn.addEventListener("click", (e) => {
			const index = Number((e.target as HTMLElement).dataset.remove);
			remotes.splice(index, 1);
			localStorage.setItem("remote_hosts", JSON.stringify(remotes));
			updateHostSelectOptions();
			openManageHostsDialog();
		});
	});

	document.getElementById("add-host-btn")?.addEventListener("click", () => {
		modal.close();
		openAddHostDialog();
	});

	document
		.getElementById("close-hosts-btn")
		?.addEventListener("click", () => {
			modal.close();
			hostSelect.value = "local";
			localStorage.setItem("host_select", "local");
		});
}

function updateHostSelectOptions() {
	if (!hostSelect) return;

	Array.from(hostSelect.options).forEach((opt) => {
		if (opt.value.startsWith("remote:")) opt.remove();
	});

	if (![...hostSelect.options].some((o) => o.value === "local")) {
		const localOpt = document.createElement("option");
		localOpt.value = "local";
		localOpt.textContent = "Local";
		hostSelect.appendChild(localOpt);
	}

	if (![...hostSelect.options].some((o) => o.value === "add_remote")) {
		const addOpt = document.createElement("option");
		addOpt.value = "add_remote";
		addOpt.textContent = "Add Remote Host";
		hostSelect.appendChild(addOpt);
	}

	if (![...hostSelect.options].some((o) => o.value === "manage_hosts")) {
		const manageOpt = document.createElement("option");
		manageOpt.value = "manage_hosts";
		manageOpt.textContent = "Manage Remote Hosts";
		hostSelect.appendChild(manageOpt);
	}

	const remotes: RemoteHost[] = JSON.parse(
		localStorage.getItem("remote_hosts") || "[]",
	);

	const addRemoteOpt = hostSelect.querySelector('option[value="add_remote"]');

	remotes.forEach((host) => {
		const opt = document.createElement("option");
		opt.value = `remote:${host.url}`;
		opt.textContent = host.alias || `Remote: ${host.url}`;

		if (addRemoteOpt) {
			hostSelect.insertBefore(opt, addRemoteOpt);
		} else {
			hostSelect.appendChild(opt);
		}
	});
}

function updateHostSelectState() {
	const v = hostSelect.value;

	if (v === "add_remote") {
		openAddHostDialog();
		return;
	}

	if (v === "manage_hosts") {
		openManageHostsDialog();
		return;
	}

	localStorage.setItem("host_select", v);
	reloadModelsForHost(v);
}

document.addEventListener("DOMContentLoaded", loadOptions);
document.addEventListener("DOMContentLoaded", updateTextareaState);
document.addEventListener("DOMContentLoaded", () => {
	setupSidebarModeTabs();
	const remotes: { url: string; alias?: string }[] = JSON.parse(
		localStorage.getItem("remote_hosts") || "[]",
	);

	if (hostSelect) {
		updateHostSelectOptions();

		hostSelect.addEventListener("change", updateHostSelectState);
	}

	window.auth.onAuthStateChange((session) => {
		currentAuthSession = session;
		authSessionResolved = true;
		updateMediaLibraryVisibility();
		loadUsageStateForUser(session?.user?.id);
		void refreshSubscriptionData(true);
	});

	remoteHostCancel?.addEventListener("click", () => {
		remoteHostDialog?.classList.add("hidden");
		if (hostSelect)
			hostSelect.value = localStorage.getItem("host_select") || "local";
	});

	remoteHostConfirm?.addEventListener("click", () => {
		let url = (remoteHostInput?.value || "").trim();
		const alias = (remoteHostAlias?.value || "").trim().substring(0, 20);

		if (!url) return;

		if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
		if (!/:\d+\/?$/.test(url) && !/:\d+\//.test(url)) {
			url = url.replace(/\/+$/, "") + ":52458";
		}
		url = url.replace(/\/+$/, "");

		const remotesStored: { url: string; alias?: string }[] = JSON.parse(
			localStorage.getItem("remote_hosts") || "[]",
		);
		if (!remotesStored.some((r) => r.url === url)) {
			remotesStored.push({ url, alias });
			localStorage.setItem("remote_hosts", JSON.stringify(remotesStored));

			const opt = document.createElement("option");
			opt.value = `remote:${url}`;
			opt.textContent = alias ? alias : `Remote: ${url}`;
			const addRemoteOpt = hostSelect?.querySelector(
				'option[value="add_remote"]',
			);
			if (addRemoteOpt && hostSelect)
				hostSelect.insertBefore(opt, addRemoteOpt);
		}

		const sel = `remote:${url}`;
		if (hostSelect) hostSelect.value = sel;
		localStorage.setItem("host_select", sel);
		remoteHostDialog?.classList.add("hidden");
		reloadModelsForHost(sel);
	});
});

async function loadOptions() {
	showSessionProgress();

	try {
		setSessionProgress(5);

		// ── Load sessions ──────────────────────────────────────────────────
		try {
			const local = await window.ollama.load();
			sessions = local && typeof local === "object" ? local : {};
			// Deferred normalization: only fix legacy root JSON fields now;
			// per-session tree normalization happens lazily on first access.
			normalizeAllSessionHistories(sessions);
		} catch (e) {
			console.warn("Failed to load local sessions, starting with empty:", e);
			sessions = {};
		}
		setSessionProgress(15);

		// ── Fire independent capability + model fetches in parallel ───────
		// This is the single biggest startup win: three sequential awaits
		// become one parallel wait. On a slow machine these can each take
		// hundreds of ms.
		const [toolResult, visionResult, modelResult] = await Promise.allSettled([
			window.ollama.getToolSupportingModels(),
			window.ollama.getVisionSupportingModels(),
			window.ollama.listModels(),
		]);

		setSessionProgress(45);

		// ── Apply tool capability result ───────────────────────────────────
		if (toolResult.status === "fulfilled") {
			modelsSupportsTools = (toolResult.value?.supportsTools || []).map((m) =>
				String(m).toLowerCase(),
			);
		} else {
			modelsSupportsTools = [];
			toolNotice =
				"Could not fetch model capabilities. Tool features may not work as expected.";
			showNotification({
				message: toolNotice,
				type: "warning",
				actions: [{ label: "Dismiss", onClick: () => void 0 }],
			});
		}

		// ── Apply vision capability result ─────────────────────────────────
		if (visionResult.status === "fulfilled") {
			modelsSupportsVision = (visionResult.value?.supportsVision || []).map((m) =>
				String(m).toLowerCase(),
			);
		} else {
			modelsSupportsVision = [];
			visionNotice =
				"Could not fetch vision model capabilities. Image uploads are disabled.";
			showNotification({
				message: visionNotice,
				type: "warning",
				actions: [{ label: "Dismiss", onClick: () => void 0 }],
			});
		}

		// ── Apply model list result ────────────────────────────────────────
		if (modelResult.status === "fulfilled") {
			const models = modelResult.value;
			models.forEach((model) => {
				const option = document.createElement("option");
				option.value = model.name;
				option.textContent = model.name
					.replace(/^(?:hf\.co|huggingface\.co)\/[^/]+\//, "")
					.replace(/-gguf72/, "");
				modelSelect.appendChild(option);
			});

			modelSelect.insertAdjacentHTML(
				"beforeend",
				`<option value="add-more-models">➕ Add more models...</option>
				 <option value="manage-models">✏️ Manage models...</option>`,
			);

			modelSelect.addEventListener("change", () => {
				if (modelSelect.value === "add-more-models")
					window.location.href = "../marketplace.html";
				else if (modelSelect.value === "manage-models")
					window.location.href = "../installed.html";
			});
		} else {
			console.warn("Could not list models:", modelResult.reason);
			modelSelect.innerHTML = `<option>error loading models</option>`;
		}

		setSessionProgress(55);

		// ── Auth + subscription (depends on nothing above) ─────────────────
		const auth = await window.auth.getSession();
		currentAuthSession = auth?.session ?? null;
		authSessionResolved = true;
		updateMediaLibraryVisibility();
		loadUsageStateForUser(currentAuthSession?.user?.id);
		// Kick off subscription refresh without blocking the progress bar
		void refreshSubscriptionData();
		setSessionProgress(60);

		// ── Sync (only when enabled + authenticated) ───────────────────────
		if (isSyncEnabled() && auth?.session?.isAuthenticated) {
			const remoteResponse = await safeCallRemote(
				() => window.sync.getRemoteSessions(),
				{ sessions: null },
			);
			setSessionProgress(70);

			if (!remoteResponse?.error && remoteResponse?.sessions) {
				const userId = auth.session.user?.id;
				const ids = Object.keys(sessions);
				ids.forEach((id) => {
					if (sessions[id].userId && sessions[id].userId !== userId) {
						delete sessions[id];
					}
				});

				await window.ollama.save(sessions);
				setSessionProgress(78);

				sessions = mergeLocalAndRemoteSessions(
					sessions as SessionMap,
					remoteResponse.sessions,
				);
				normalizeAllSessionHistories(sessions);

				await window.ollama.save(sessions);
				setSessionProgress(88);

				const freshAuth = await window.auth.getSession();
				if (freshAuth?.session?.isAuthenticated) {
					await safeCallRemote(() =>
						window.sync.saveAllSessions(sessions),
					);
				}
			}
		}

		// ── Asset GC: collect used asset IDs, prune orphans ───────────────
		// Collect IDs lazily — collectUsedAssetIds calls getSessionFlatHistory
		// per session which will trigger on-demand tree normalization.
		const assetsOnDisk = await window.utils.listAssets();
		const usedAssets = collectUsedAssetIds(sessions);

		// Prune orphaned assets in small batches to avoid blocking the main
		// thread for large asset sets on constrained hardware.
		const orphans = assetsOnDisk.filter((id) => !usedAssets.has(id));
		const BATCH = 8;
		for (let i = 0; i < orphans.length; i += BATCH) {
			await Promise.all(orphans.slice(i, i + BATCH).map((id) => window.utils.rmAsset(id).catch(() => {})));
			if (i + BATCH < orphans.length) {
				await new Promise((r) => setTimeout(r, 0));
			}
		}

        const requestedSession = urlParams.get("session");
        currentSessionId = requestedSession && Object.prototype.hasOwnProperty.call(sessions, requestedSession)
            ? requestedSession
            : Object.keys(sessions)[0] || createNewSession();
        if (requestedSession && requestedSession === currentSessionId) {
            lastAccessMap[currentSessionId] = Date.now();
            saveLastAccessMap();
        }
		renderSessionList();
		await renderChat();
		// initMediaLibrary is not on the critical path — defer it
		setTimeout(() => initMediaLibrary(), 0);
		setSessionProgress(95);

		try {
			if (!lightningEnabled) {
				const requestedModel = urlParams.get("model");
				if (requestedModel != null) {
					modelSelect.value = requestedModel;
				} else {
					const savedModel = sessions[currentSessionId]?.model;
					if (savedModel && savedModel !== LIGHTNING_MODEL_VALUE) {
						modelSelect.value = savedModel;
					}
				}
			}
		} catch (e) {
			console.warn(e);
			void 0;
		}
		void setToolSupport();
		setVisionSupport();
	} catch (err) {
		console.error(err);
		modelSelect.innerHTML = `<option>Error loading models</option>`;
	} finally {
		hideSessionProgress();

		if (await isOffline()) {
			showNotification({
				message:
					"⚠️ No internet connection — Using offline sessions only. Tool requests will fail",
				type: "warning",
			});
		} else {
			// Check Lightning status without blocking app render
			fetch("https://sharktide-lightning.hf.space/status/")
				.then(async (res) => {
					if (!res.ok) {
						showNotification({
							message: `⚠️ Lightning service unreachable (HTTP ${res.status})`,
							type: "error",
						});
						return;
					}
					const data = await res.json();
					Object.entries(data.services).forEach(([name, svc]) => {
						if (svc.state === "degraded") {
							showNotification({ message: svc.message, type: "warning" });
						} else if (svc.state === "offline") {
							showNotification({ message: svc.message, type: "error" });
						}
					});
				})
				.catch(() => {
					showNotification({
						message: "⚠️ Could not reach Lightning status endpoint.",
						type: "error",
					});
				});
		}
	}
}

function generateSessionId() {
	return crypto.randomUUID();
}

async function reloadModelsForHost(hostValue: string) {
	modelSelect.innerHTML = `<option disabled>Loading models…</option>`;

	const clientUrl = hostValue.startsWith("remote:")
		? hostValue.replace("remote:", "")
		: undefined;

	try {
		const models = await window.ollama.listModels(clientUrl);

		modelSelect.innerHTML = "";

		for (const model of models) {
			const opt = document.createElement("option");
			opt.value = model.name;
			opt.textContent = model.name
				.replace(/^(?:hf\.co|huggingface\.co)\/[^/]+\//, "")
				.replace(/-gguf72/, "");
			modelSelect.appendChild(opt);
		}

		modelSelect.insertAdjacentHTML(
			"beforeend",
			`<option value="add-more-models">➕ Add more models...</option>
			 <option value="manage-models">✏️ Manage models...</option>`,
		);

		if (
			![...modelSelect.options].some((o) => o.value === modelSelect.value)
		) {
			modelSelect.selectedIndex = 0;
		}

		void setToolSupport();
		setVisionSupport();
	} catch (err: any) {
		console.error("Model reload failed:", err);

		modelSelect.innerHTML = "";

		if (err?.code === "UNAUTHORIZED") {
			modelSelect.innerHTML = `<option disabled>🔒 Unauthorized</option>`;

			showNotification({
				message:
					"You are not authorized to list models on this remote host.",
				type: "error",
				actions: [
					{
						label: "Manage Hosts",
						onClick: () => openManageHostsDialog(),
					},
				],
			});
		} else {
			modelSelect.innerHTML = `<option disabled>Error loading models</option>`;

			showNotification({
				message: "Failed to fetch models from the selected host.",
				type: "error",
			});
		}
	}
}

function showContextMenu(x, y, sessionId, sessionName) {
	const menu = document.getElementById("session-context-menu");
	menu.style.left = `${x}px`;
	menu.style.top = `${y}px`;
	menu.classList.remove("hidden");

	const handleClick = (e) => {
		const action = e.target.dataset.action;
		switch (action) {
			case "delete":
				deleteSession(sessionId);
				break;
			case "delete_all":
				modal.open({
					title: "Delete All Sessions",
					html: `<p><strong>This cannot be undone.</strong></p>`,
					actions: [
						{
							id: "cancel-delete-all",
							label: "Cancel",
							onClick: () => modal.close(),
						},
						{
							id: "confirm-delete-all",
							label: "Delete All",
							onClick: async () => {
								sessions = {};
								currentSessionId = null;
								modal.close();

								await window.ollama.save(sessions);

								const auth = await window.auth.getSession();
								if (isSyncEnabled() && auth?.session?.isAuthenticated) {
									await safeCallRemote(() =>
										window.sync.saveAllSessions(sessions),
									);
								}

								location.reload();
							},
						},
					],
				});

				break;
			case "rename":
				openRenameDialog(sessionId, sessionName);
				break;
			case "report":
				openReportDialog();
				break;
		}
		closeContextMenu();
	};

	menu.querySelectorAll(".context-item").forEach((item) => {
		item.onclick = handleClick;
	});

	document.addEventListener("click", closeContextMenu, { once: true });
}

function closeContextMenu() {
	const menu = document.getElementById("session-context-menu");
	menu.classList.add("hidden");
}

function deleteSession(sessionId) {
	modal.open({
		title: "Delete Session",
		html: `<p>This session will be permanently deleted.</p>`,
		actions: [
			{
				id: "cancel-delete-session",
				label: "Cancel",
				onClick: () => modal.close(),
			},
			{
				id: "confirm-delete-session",
				label: "Delete",
				onClick: async () => {
					delete sessions[sessionId];
					// Clear caches for the deleted session
					sessionHistoryRoots.delete(sessionId);
					sessionFlatHistoryCache.delete(sessionId);
					normalizedSessionIds.delete(sessionId);
					markdownCache.delete(sessionId);

					if (currentSessionId === sessionId) {
						currentSessionId = Object.keys(sessions)[0] || null;
					}

					await window.ollama.save(sessions);

					const auth = await window.auth.getSession();
					if (isSyncEnabled() && auth?.session?.isAuthenticated) {
						await safeCallRemote(() =>
							window.sync.saveAllSessions(sessions),
						);
					}

					renderSessionList();
					modal.close();
					location.reload();
				},
			},
		],
	});
}

function openRenameDialog(sessionId, currentName) {
	modal.open({
		title: "Rename Session",
		html: `
			<input id="rename-input"
				class="modal-input"
				value="${currentName}"
				placeholder="Session name" />
		`,
		actions: [
			{
				id: "cancel-rename-session",
				label: "Cancel",
				onClick: () => modal.close(),
			},
			{
				id: "save-rename-session",
				label: "Save",
				onClick: async () => {
					const input = document.getElementById(
						"rename-input",
					) as HTMLInputElement;

					const name = input.value.trim();
					if (!name) {
						return;
					}

					sessions[sessionId].name = name;
					await window.ollama.save(sessions);

					const auth = await window.auth.getSession();
					if (isSyncEnabled() && auth?.session?.isAuthenticated) {
						await safeCallRemote(() =>
							window.sync.saveAllSessions(sessions),
						);
					}

					renderSessionList();
					modal.close();
				},
			},
		],
	});
}

function openReportDialog(): void {
	modal.open({
		title: "Report Issue",
		html: `
			<p>If you encountered a problem, please report it.</p>
			<a href="https://github.com/sharktide/inferenceport/issues"
			   target="_blank">Open GitHub Issues</a>
		`,
		actions: [
			{
				id: "close-report-dialog",
				label: "Close",
				onClick: () => modal.close(),
			},
		],
	});
}

function createNewSession(): string {
	const id = generateSessionId();
	const name = new Date().toLocaleString();
	lastAccessMap[id] = Date.now();
	saveLastAccessMap();
	sessions[id] = {
		model: lightningEnabled ? LIGHTNING_MODEL_VALUE : modelSelect.value,
		name,
		history: [],
		favorite: false,
	};
	currentSessionId = id;
	window.ollama.save(sessions);

	window.auth.getSession().then(async (auth) => {
		if (isSyncEnabled() && auth?.session?.isAuthenticated) {
			await safeCallRemote(() => window.sync.saveAllSessions(sessions));
		}
		scheduleRenderSessionList();
	});
	scheduleRenderSessionList();
	renderChat();
	return id;
}

function handleSessionClick(sessionId): void {
	currentSessionId = sessionId;
	lastAccessMap[sessionId] = Date.now();
	saveLastAccessMap();
	scheduleRenderSessionList();
	renderChat();
	return void 0;
}

function computeSessionSortOrder(): string[] {
	return Object.entries(sessions)
		.sort(([idA, a], [idB, b]) => {
			if (a.favorite !== b.favorite) return b.favorite - a.favorite;

			const at = lastAccessMap[idA] || 0;
			const bt = lastAccessMap[idB] || 0;
			if (at !== bt) return bt - at;

			return (a.name || "").localeCompare(b.name || "");
		})
		.map(([id]) => id);
}

function getSessionSortOrder(): string[] {
	if (!sessionSortOrder) {
		sessionSortOrder = computeSessionSortOrder();
		return sessionSortOrder;
	}

	const known = new Set(sessionSortOrder);
	Object.keys(sessions).forEach((id) => {
		if (!known.has(id)) sessionSortOrder.push(id);
	});

	sessionSortOrder = sessionSortOrder.filter((id) =>
		Object.prototype.hasOwnProperty.call(sessions, id),
	);

	return sessionSortOrder;
}

// ── rAF-debounced session list render ─────────────────────────────────────────
// Multiple callers (auth change, star toggle, save callbacks) often fire in the
// same tick. Coalesce them into a single rAF to avoid redundant DOM work.
let sessionListRafId: number | null = null;

function scheduleRenderSessionList(): void {
	if (sessionListRafId !== null) return;
	sessionListRafId = requestAnimationFrame(() => {
		sessionListRafId = null;
		renderSessionList();
	});
}

function renderSessionList(): void {
	sessionList.innerHTML = "";

	const searchTerm =
		document.getElementById("session-search")?.value?.toLowerCase() || "";

	const sortedSessions = getSessionSortOrder()
		.map((id) => [id, sessions[id]] as const)
		.filter(([, session]) =>
			session?.name?.toLowerCase().includes(searchTerm),
		);

	sortedSessions.forEach(([id, session]) => {
		const li = document.createElement("li");
		li.className = id === currentSessionId ? "active-session" : "";

		const name = session.name || `${new Date(+id).toLocaleTimeString()}`;

		const nameSpan = document.createElement("span");
		nameSpan.className = "session-name";
		nameSpan.textContent = name;

		nameSpan.onclick = () => handleSessionClick(id);

		nameSpan.addEventListener("contextmenu", (e) => {
			e.preventDefault();
			showContextMenu(e.pageX, e.pageY, id, name);
		});

		const star = document.createElement("span");
		star.className = "favorite-icon";
		star.textContent = session.favorite ? "★" : "☆";

		star.onclick = (e) => {
			e.stopPropagation();
			session.favorite = !session.favorite;
			window.ollama.save(sessions);

			window.auth.getSession().then(async (auth) => {
				if (isSyncEnabled() && auth?.session?.isAuthenticated) {
					await safeCallRemote(() =>
						window.sync.saveAllSessions(sessions),
					);
				}
				scheduleRenderSessionList();
			});
			scheduleRenderSessionList();
		};

		const menuBtn = document.createElement("button");
		menuBtn.className = "menu-btn";
		menuBtn.setAttribute("aria-label", "Open session menu");
		menuBtn.title = "Open session menu";
		menuBtn.innerText = "⋯";
		menuBtn.onclick = (e) => {
			e.stopPropagation();
			const rect = menuBtn.getBoundingClientRect();
			const x = rect.right + window.scrollX - 8;
			const y = rect.bottom + window.scrollY + 4;
			showContextMenu(x, y, id, name);
		};
		menuBtn.addEventListener("keydown", (e) => {
			if (e.key === "Enter" || e.key === " ") {
				e.preventDefault();
				e.stopPropagation();
				const rect = menuBtn.getBoundingClientRect();
				const x = rect.right + window.scrollX - 8;
				const y = rect.bottom + window.scrollY + 4;
				showContextMenu(x, y, id, name);
			}
		});

		const nameWrapper = document.createElement("div");
		nameWrapper.className = "session-name-wrapper";
		nameWrapper.appendChild(nameSpan);
		nameWrapper.appendChild(star);
		nameWrapper.appendChild(menuBtn);
		li.appendChild(nameWrapper);

		sessionList.appendChild(li);
		if (session.__merged) {
			li.classList.add("merged-session");
		}
	});
	return void 0;
}

function getEnabledToolCount(): number {
	const builtInCount = Number(searchEnabled) + Number(imgEnabled) + Number(videoEnabled) + Number(audioEnabled) + Number(presentationEnabled);
	return builtInCount + enabledCustomToolIds.length;
}

function updateToolButtonActiveState(): void {
	const count = getEnabledToolCount();
	const setState = (btn: HTMLButtonElement | null) => {
		if (!btn) return;
		btn.classList.toggle("active", count > 0);
		btn.setAttribute("aria-pressed", String(count > 0));
		btn.setAttribute("title", count > 0 ? `${count} tools enabled` : "No tools enabled");
	};
	setState(toolsBtn);
	setState(toolsBtnMini);
	if (toolsLabel) {
		toolsLabel.textContent = count > 0 ? `Tools (${count})` : "Tools";
	}
}

async function refreshCustomTools(): Promise<void> {
	try {
		const list = await window.ollama.listCustomTools();
		cachedCustomTools = Array.isArray(list) ? list : [];
		const registry = await window.ollama.listCustomToolRegistry().catch(() => []);
		const myRegistry = await window.ollama.listMyCustomToolRegistry().catch(() => []);
		cachedMyUploadedRegistryRecords = Array.isArray(myRegistry) ? myRegistry : [];
		const registryRecords = Array.isArray(registry) ? registry : [];
		const installedRegistryIds = cachedCustomTools
			.filter((tool) => tool.registry)
			.map((tool) => tool.id);
		const installedRecords = await Promise.all(
			installedRegistryIds.map((id) =>
				window.ollama.getCustomToolRegistryItem(id).catch(() => null),
			),
		);
		const mergedRegistryRecords = new Map<string, CustomToolRegistryRecord>();
		for (const record of registryRecords) {
			mergedRegistryRecords.set(record.id, record);
		}
		for (const record of installedRecords) {
			if (record) mergedRegistryRecords.set(record.id, record);
		}
		cachedCustomToolRegistryRecords = [...mergedRegistryRecords.values()];
		const existingIds = new Set(cachedCustomTools.map((tool) => tool.id));
		const nextEnabled = enabledCustomToolIds.filter((id) => existingIds.has(id));
		if (nextEnabled.length !== enabledCustomToolIds.length) {
			enabledCustomToolIds = nextEnabled;
			toolSettings.setCustomToolIds(nextEnabled);
		}
	} catch {
		cachedCustomTools = [];
		cachedCustomToolRegistryRecords = [];
		cachedMyUploadedRegistryRecords = [];
	}
}

function setToolEnableState(
	tool: "webSearch" | "imageGen" | "videoGen" | "audioGen" | "presentationGen",
	enable: boolean,
): boolean {
	if (!enable) {
		toolSettings.setToolEnabled(tool, false);
		return true;
	}
	if (!toolsSupportedInUi) {
		showToolsUnsupportedModal();
		return false;
	}
	if (tool === "imageGen" && !enforceLimit("imagesDaily")) return false;
	if (tool === "videoGen" && !enforceLimit("videosDaily")) return false;
	if (tool === "audioGen" && !enforceLimit("audioWeekly")) return false;
	toolSettings.setToolEnabled(tool, true);
	return true;
}

function escapeHtmlUnsafe(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

const CUSTOM_TOOL_UUID_REGEX =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuidToolId(value: string): boolean {
	return CUSTOM_TOOL_UUID_REGEX.test(value.trim());
}

function toolIconSvg(kind: string): string {
	const icons: Record<string, string> = {
		presentation: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="14" rx="2"/><path d="M12 17v4m-5 0h10M7 8h10M7 12h5"/></svg>',
		search: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m21 21-4.3-4.3"/><circle cx="11" cy="11" r="7"/></svg>',
		image: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m8 13 2.2-2.2a1.4 1.4 0 0 1 2 0L17 16"/><circle cx="8.5" cy="9.5" r="1.2"/></svg>',
		video: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3z"/></svg>',
		audio: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5l10-2v13"/><circle cx="7" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>',
		custom: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="10" height="16" rx="2"/><path d="M7 8h2"/><path d="M7 12h2"/><path d="M7 16h2"/><circle cx="18" cy="8" r="3"/><path d="M18 3.8v1.4"/><path d="M18 10.8v1.4"/><path d="M22.2 8h-1.4"/><path d="M15.2 8h-1.4"/><path d="m20.9 5.1-1 1"/><path d="m16.1 9.9-1 1"/><path d="m20.9 10.9-1-1"/><path d="m16.1 6.1-1-1"/></svg>',
		code: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 9-4 3 4 3"/><path d="m16 9 4 3-4 3"/><path d="m14 4-4 16"/></svg>',
		upload: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M5 20h14"/></svg>',
		download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>',
		unpublish: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 16h1.5a3.5 3.5 0 0 0 0-7 5.5 5.5 0 0 0-10.6-1.6A4.5 4.5 0 0 0 6.5 16H8"/><path d="m8 20 8-8"/><path d="m8 12 8 8"/></svg>',
		trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M6 7l1 14h10l1-14"/><path d="M9 7V4h6v3"/></svg>',
		edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
	};
	return icons[kind] || icons.custom;
}

function builtInToolToggleHtml(
	key: "webSearch" | "imageGen" | "videoGen" | "audioGen" | "presentationGen",
	label: string,
	icon: string,
	enabled: boolean,
): string {
	return `
		<button
			type=\"button\"
			class=\"tool-toggle-btn icon-only ${enabled ? "active" : ""}\"
			data-toggle-built-in=\"${key}\"
			title=\"${escapeHtmlUnsafe(label)}\"
			aria-label=\"${escapeHtmlUnsafe(label)}\"
			aria-pressed=\"${String(enabled)}\">
			${toolIconSvg(icon)}
		</button>
	`;
}

function getRegistryRecordForTool(toolId: string): CustomToolRegistryRecord | undefined {
	return cachedCustomToolRegistryRecords.find((record) => record.id === toolId);
}

const CUSTOM_TOOL_LANGUAGES: Array<{ value: CustomToolLanguage; label: string }> = [
	{ value: "javascript", label: "JavaScript (Node)" },
	{ value: "typescript", label: "TypeScript" },
	{ value: "python", label: "Python" },
	{ value: "go", label: "Go" },
	{ value: "ruby", label: "Ruby" },
	{ value: "php", label: "PHP" },
	{ value: "java", label: "Java" },
	{ value: "c", label: "C" },
	{ value: "cpp", label: "C++" },
	{ value: "rust", label: "Rust" },
	{ value: "swift", label: "Swift" },
	{ value: "powershell", label: "PowerShell" },
];

function parseSemver(versionRaw?: string): { major: number; minor: number; patch: number; prerelease: string[] } | null {
	const version = (versionRaw || "0.0.0").trim();
	const match = version.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
	if (!match) return null;
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		prerelease: match[4] ? match[4].split(".") : [],
	};
}

function compareSemver(aRaw?: string, bRaw?: string): number {
	const a = parseSemver(aRaw);
	const b = parseSemver(bRaw);
	if (!a || !b) return 0;
	if (a.major !== b.major) return a.major > b.major ? 1 : -1;
	if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
	if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;
	const aPre = a.prerelease;
	const bPre = b.prerelease;
	if (!aPre.length && bPre.length) return 1;
	if (aPre.length && !bPre.length) return -1;
	if (!aPre.length && !bPre.length) return 0;
	const len = Math.max(aPre.length, bPre.length);
	for (let i = 0; i < len; i++) {
		const av = aPre[i];
		const bv = bPre[i];
		if (typeof av === "undefined") return -1;
		if (typeof bv === "undefined") return 1;
		const an = /^\d+$/.test(av) ? Number(av) : NaN;
		const bn = /^\d+$/.test(bv) ? Number(bv) : NaN;
		if (!Number.isNaN(an) && !Number.isNaN(bn) && an !== bn) return an > bn ? 1 : -1;
		if (Number.isNaN(an) && Number.isNaN(bn) && av !== bv) return av > bv ? 1 : -1;
		if (Number.isNaN(an) && !Number.isNaN(bn)) return 1;
		if (!Number.isNaN(an) && Number.isNaN(bn)) return -1;
	}
	return 0;
}

function shouldShowPushLocalUpdate(tool: CustomToolManifest): boolean {
	const record = getRegistryRecordForTool(tool.id);
	if (!tool.published || !record) return false;
	return compareSemver(tool.version || "0.1.0", record.version || "0.1.0") > 0;
}

function buildCodeDiffSummary(oldCode: string, newCode: string, maxLines = 80): string {
	const oldLines = oldCode.split(/\r?\n/);
	const newLines = newCode.split(/\r?\n/);
	const out: string[] = [];
	const limit = Math.max(oldLines.length, newLines.length);
	for (let i = 0; i < limit && out.length < maxLines; i++) {
		const before = oldLines[i] ?? "";
		const after = newLines[i] ?? "";
		if (before === after) continue;
		out.push(`- ${before}`);
		out.push(`+ ${after}`);
	}
	if (!out.length) return "No source differences detected.";
	if (limit > maxLines) out.push("...diff truncated...");
	return out.join("\n");
}

function isRegistryRecordNewer(tool: CustomToolManifest): boolean {
	const record = getRegistryRecordForTool(tool.id);
	if (!record?.updatedAt) return false;
	const localRegistryUpdatedAt = tool.registry?.updatedAt || tool.registry?.uploadedAt || tool.updatedAt;
	return Date.parse(record.updatedAt) > Date.parse(localRegistryUpdatedAt || "");
}

function isToolOwnedByCurrentUser(tool: CustomToolManifest): boolean {
	if (!tool.registry) return true;
	const currentUserId = currentAuthSession?.user?.id || null;
	return Boolean(tool.authorUserId && currentUserId && tool.authorUserId === currentUserId);
}

function toolActionButtonHtml(
	action: string,
	toolId: string,
	label: string,
	icon: string,
	danger = false,
): string {
	const safeId = escapeHtmlUnsafe(toolId);
	const safeLabel = escapeHtmlUnsafe(label);
	return `
		<button type=\"button\" class=\"tool-card-action ${danger ? "danger" : ""}\" data-${action}=\"${safeId}\" title=\"${safeLabel}\" aria-label=\"${safeLabel}\" style=\"max-width: fit-content;\">
			${toolIconSvg(icon)}
			<span class=\"tool-card-action-label\">${safeLabel}</span>
		</button>
	`;
}

function customToolUserInputsPlaceholder(): string {
	return '[{"name":"api_key","label":"API key","description":"Private token used by this tool","secret":true,"required":true}]';
}

type CustomToolAssistantParamInput = {
	name: string;
	type: string;
	description?: string;
	required: boolean;
};

type StructuredEditorMode = "form" | "json";

const CUSTOM_TOOL_PARAM_TYPES = [
	"string",
	"number",
	"integer",
	"boolean",
	"array",
	"object",
] as const;

function sanitizeCustomToolInputName(value: string): string {
	return value.trim().replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 64);
}

function normalizeCustomToolParamType(value: unknown): string {
	const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
	return CUSTOM_TOOL_PARAM_TYPES.includes(normalized as (typeof CUSTOM_TOOL_PARAM_TYPES)[number])
		? normalized
		: "string";
}

function schemaToAssistantParamInputs(schema: unknown): CustomToolAssistantParamInput[] {
	const record = schema && typeof schema === "object" && !Array.isArray(schema)
		? (schema as Record<string, unknown>)
		: {};
	const properties =
		record.properties && typeof record.properties === "object" && !Array.isArray(record.properties)
			? (record.properties as Record<string, unknown>)
			: {};
	const required = Array.isArray(record.required)
		? new Set(
				record.required
					.filter((entry): entry is string => typeof entry === "string")
					.map((entry) => entry.trim())
					.filter((entry) => entry.length > 0),
			)
		: new Set<string>();
	const rows = Object.entries(properties).map(([name, value]) => {
		const prop = value && typeof value === "object" && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {};
		return {
			name: sanitizeCustomToolInputName(name),
			type: normalizeCustomToolParamType(prop.type),
			description: typeof prop.description === "string" ? prop.description : "",
			required: required.has(name),
		};
	});
	return rows.length ? rows : [{ name: "", type: "string", description: "", required: false }];
}

function assistantParamInputsToSchema(rows: CustomToolAssistantParamInput[]): Record<string, unknown> {
	const properties: Record<string, unknown> = {};
	const required: string[] = [];
	for (const row of rows) {
		const name = sanitizeCustomToolInputName(row.name || "");
		if (!name) continue;
		properties[name] = {
			type: normalizeCustomToolParamType(row.type),
			...(row.description?.trim() ? { description: row.description.trim().slice(0, 240) } : {}),
		};
		if (row.required) required.push(name);
	}
	return {
		type: "object",
		properties,
		required,
		additionalProperties: true,
	};
}

function parseCustomToolUserInputs(raw: string): CustomToolUserInput[] | undefined {
	const trimmed = raw.trim();
	if (!trimmed) return [];
	const parsed = JSON.parse(trimmed);
	if (!Array.isArray(parsed)) {
		throw new Error("Private user inputs must be a JSON array.");
	}
	return parsed
		.filter((item) => item && typeof item === "object" && !Array.isArray(item))
		.map((item) => {
			const record = item as Record<string, unknown>;
			const name = sanitizeCustomToolInputName(String(record.name || ""));
			return {
				name,
				label: typeof record.label === "string" ? record.label.trim().slice(0, 80) : undefined,
				description:
					typeof record.description === "string"
						? record.description.trim().slice(0, 240)
						: undefined,
				required: record.required !== false,
				secret: record.secret !== false,
			} satisfies CustomToolUserInput;
		})
		.filter((item) => item.name.length > 0);
}

function renderAssistantParamRow(row: CustomToolAssistantParamInput): string {
	const options = CUSTOM_TOOL_PARAM_TYPES.map(
		(type) =>
			`<option value="${type}" ${normalizeCustomToolParamType(row.type) === type ? "selected" : ""}>${type}</option>`,
	).join("");
	return `
		<div class="custom-tool-structured-row" data-param-row>
			<input type="text" data-field="name" placeholder="city" value="${escapeHtmlUnsafe(row.name || "")}" />
			<select data-field="type">${options}</select>
			<input type="text" data-field="description" placeholder="What this parameter is for" value="${escapeHtmlUnsafe(row.description || "")}" />
			<label class="custom-tool-inline-check">
				<input type="checkbox" data-field="required" ${row.required ? "checked" : ""} />
				Required
			</label>
			<button type="button" class="custom-tool-row-remove" data-remove-row>Remove</button>
		</div>
	`;
}

function renderUserInputRow(row?: CustomToolUserInput): string {
	return `
		<div class="custom-tool-structured-row custom-tool-user-input-row" data-user-input-row>
			<input type="text" data-field="name" placeholder="api_key" value="${escapeHtmlUnsafe(row?.name || "")}" />
			<input type="text" data-field="label" placeholder="Label shown to user" value="${escapeHtmlUnsafe(row?.label || "")}" />
			<input type="text" data-field="description" placeholder="Private input description" value="${escapeHtmlUnsafe(row?.description || "")}" />
			<label class="custom-tool-inline-check">
				<input type="checkbox" data-field="required" ${row?.required === false ? "" : "checked"} />
				Required
			</label>
			<label class="custom-tool-inline-check">
				<input type="checkbox" data-field="secret" ${row?.secret === false ? "" : "checked"} />
				Hidden
			</label>
			<button type="button" class="custom-tool-row-remove" data-remove-row>Remove</button>
		</div>
	`;
}

function collectAssistantParamRows(containerId: string): CustomToolAssistantParamInput[] {
	const container = document.getElementById(containerId);
	if (!container) return [];
	return Array.from(container.querySelectorAll<HTMLElement>("[data-param-row]")).map((rowEl) => {
		const get = (field: string) =>
			(rowEl.querySelector(`[data-field="${field}"]`) as HTMLInputElement | HTMLSelectElement | null);
		return {
			name: (get("name") as HTMLInputElement | null)?.value || "",
			type: (get("type") as HTMLSelectElement | null)?.value || "string",
			description: (get("description") as HTMLInputElement | null)?.value || "",
			required: Boolean((get("required") as HTMLInputElement | null)?.checked),
		};
	});
}

function collectUserInputRows(containerId: string): CustomToolUserInput[] {
	const container = document.getElementById(containerId);
	if (!container) return [];
	const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-user-input-row]")).map((rowEl) => {
		const get = (field: string) =>
			(rowEl.querySelector(`[data-field="${field}"]`) as HTMLInputElement | null);
		return {
			name: sanitizeCustomToolInputName(get("name")?.value || ""),
			label: get("label")?.value?.trim() || undefined,
			description: get("description")?.value?.trim() || undefined,
			required: Boolean(get("required")?.checked),
			secret: Boolean(get("secret")?.checked),
		} satisfies CustomToolUserInput;
	});
	return rows.filter((entry) => entry.name.length > 0);
}

function setStructuredEditorMode(
	prefix: string,
	section: "params" | "user-inputs",
	mode: StructuredEditorMode,
): void {
	const formWrap = document.getElementById(`${prefix}-${section}-form-wrap`);
	const jsonWrap = document.getElementById(`${prefix}-${section}-json-wrap`);
	const toggle = document.getElementById(`${prefix}-${section}-mode-toggle`) as HTMLButtonElement | null;
	if (formWrap) formWrap.style.display = mode === "form" ? "" : "none";
	if (jsonWrap) jsonWrap.style.display = mode === "json" ? "" : "none";
	if (toggle) {
		toggle.setAttribute("data-mode", mode);
		toggle.textContent = mode === "form" ? "Switch to JSON editor" : "Switch to visual editor";
	}
}

function setupCustomToolStructuredEditors(options: {
	prefix: string;
	initialParameters?: unknown;
	initialUserInputs?: CustomToolUserInput[];
}): void {
	const { prefix, initialParameters, initialUserInputs } = options;
	const paramsRowsId = `${prefix}-params-form-rows`;
	const userRowsId = `${prefix}-user-inputs-form-rows`;
	const paramsTextarea = document.getElementById(`${prefix}-params`) as HTMLTextAreaElement | null;
	const userInputsTextarea = document.getElementById(`${prefix}-user-inputs`) as HTMLTextAreaElement | null;
	const paramsRows = document.getElementById(paramsRowsId);
	const userRows = document.getElementById(userRowsId);
	if (!paramsRows || !userRows || !paramsTextarea || !userInputsTextarea) return;

	const renderParams = (rows: CustomToolAssistantParamInput[]) => {
		paramsRows.innerHTML = rows.map((row) => renderAssistantParamRow(row)).join("");
		if (!rows.length) {
			paramsRows.innerHTML = renderAssistantParamRow({
				name: "",
				type: "string",
				description: "",
				required: false,
			});
		}
	};
	const renderUserInputs = (rows: CustomToolUserInput[]) => {
		userRows.innerHTML = rows.map((row) => renderUserInputRow(row)).join("");
		if (!rows.length) userRows.innerHTML = renderUserInputRow();
	};

	renderParams(schemaToAssistantParamInputs(initialParameters));
	renderUserInputs(Array.isArray(initialUserInputs) ? initialUserInputs : []);
	paramsTextarea.value = JSON.stringify(
		assistantParamInputsToSchema(collectAssistantParamRows(paramsRowsId)),
		null,
		2,
	);
	userInputsTextarea.value = JSON.stringify(
		collectUserInputRows(userRowsId),
		null,
		2,
	);
	setStructuredEditorMode(prefix, "params", "form");
	setStructuredEditorMode(prefix, "user-inputs", "form");

	document.getElementById(`${prefix}-add-param-row`)?.addEventListener("click", () => {
		paramsRows.insertAdjacentHTML(
			"beforeend",
			renderAssistantParamRow({
				name: "",
				type: "string",
				description: "",
				required: false,
			}),
		);
	});

	document.getElementById(`${prefix}-add-user-input-row`)?.addEventListener("click", () => {
		userRows.insertAdjacentHTML("beforeend", renderUserInputRow());
	});

	paramsRows.addEventListener("click", (event) => {
		const button = (event.target as HTMLElement | null)?.closest("[data-remove-row]");
		if (!button) return;
		button.closest("[data-param-row]")?.remove();
		if (!paramsRows.querySelector("[data-param-row]")) {
			paramsRows.insertAdjacentHTML(
				"beforeend",
				renderAssistantParamRow({
					name: "",
					type: "string",
					description: "",
					required: false,
				}),
			);
		}
	});

	userRows.addEventListener("click", (event) => {
		const button = (event.target as HTMLElement | null)?.closest("[data-remove-row]");
		if (!button) return;
		button.closest("[data-user-input-row]")?.remove();
		if (!userRows.querySelector("[data-user-input-row]")) {
			userRows.insertAdjacentHTML("beforeend", renderUserInputRow());
		}
	});

	document.getElementById(`${prefix}-params-mode-toggle`)?.addEventListener("click", () => {
		const toggle = document.getElementById(`${prefix}-params-mode-toggle`) as HTMLButtonElement | null;
		const current = (toggle?.getAttribute("data-mode") as StructuredEditorMode) || "form";
		if (current === "form") {
			const schema = assistantParamInputsToSchema(collectAssistantParamRows(paramsRowsId));
			paramsTextarea.value = JSON.stringify(schema, null, 2);
			setStructuredEditorMode(prefix, "params", "json");
			return;
		}
		try {
			const parsed = paramsTextarea.value.trim()
				? JSON.parse(paramsTextarea.value)
				: { type: "object", properties: {}, required: [], additionalProperties: true };
			renderParams(schemaToAssistantParamInputs(parsed));
			setStructuredEditorMode(prefix, "params", "form");
		} catch {
			showNotification({ type: "error", message: "Input parameter schema JSON is invalid." });
		}
	});

	document.getElementById(`${prefix}-user-inputs-mode-toggle`)?.addEventListener("click", () => {
		const toggle = document.getElementById(`${prefix}-user-inputs-mode-toggle`) as HTMLButtonElement | null;
		const current = (toggle?.getAttribute("data-mode") as StructuredEditorMode) || "form";
		if (current === "form") {
			userInputsTextarea.value = JSON.stringify(collectUserInputRows(userRowsId), null, 2);
			setStructuredEditorMode(prefix, "user-inputs", "json");
			return;
		}
		try {
			const parsed = parseCustomToolUserInputs(userInputsTextarea.value || "") || [];
			renderUserInputs(parsed);
			setStructuredEditorMode(prefix, "user-inputs", "form");
		} catch (err) {
			showNotification({
				type: "error",
				message: err instanceof Error ? err.message : "Private user inputs JSON is invalid.",
			});
		}
	});
}

function renderCustomToolCards(
	tools: CustomToolManifest[],
	emptyTitle: string,
	emptyBody: string,
): string {
	if (!tools.length) {
		return `
			<div class=\"custom-tool-empty\">
				<strong>${escapeHtmlUnsafe(emptyTitle)}</strong>
				<span>${escapeHtmlUnsafe(emptyBody)}</span>
			</div>
		`;
	}
	return tools
		.map((tool) => {
			const enabled = enabledCustomToolIds.includes(tool.id);
			const safeName = escapeHtmlUnsafe(tool.name);
			const safeAuthor = escapeHtmlUnsafe(tool.authorEmail);
			const safeId = escapeHtmlUnsafe(tool.id);
			const safeFunction = escapeHtmlUnsafe(tool.openai?.functionName || "");
			const safeVersion = escapeHtmlUnsafe(tool.version || "0.1.0");
			const ownedByCurrentUser = isToolOwnedByCurrentUser(tool);
			const updateAvailable = tool.registry ? isRegistryRecordNewer(tool) : false;
			const safeStatus = updateAvailable
				? "Update available"
				: tool.published
					? "Registry"
					: "Local";
			const publishLabel = tool.published ? "Push update" : "Publish";
			const ownerActions = ownedByCurrentUser
				? `
					${toolActionButtonHtml("edit-custom-tool", tool.id, `Edit`, "edit")}
					${!tool.published || shouldShowPushLocalUpdate(tool) ? toolActionButtonHtml("publish-custom-tool", tool.id, `${publishLabel}`, "upload") : ""}
					${tool.published ? toolActionButtonHtml("unpublish-custom-tool", tool.id, `Take down`, "unpublish") : ""}
				`
				: "";
			const consumerActions =
				!ownedByCurrentUser && updateAvailable
					? toolActionButtonHtml("refresh-custom-tool", tool.id, `Install latest ${tool.name}`, "download")
					: "";
			return `
				<div class=\"custom-tool-item\" data-custom-tool-id=\"${safeId}\">
					<div class=\"custom-tool-main\">
						<button
							type=\"button\"
							class=\"tool-toggle-btn icon-only ${enabled ? "active" : ""}\"
							data-toggle-custom-tool=\"${safeId}\"
							title=\"${safeName}\"
							aria-label=\"${safeName}\"
							aria-pressed=\"${String(enabled)}\">
							${toolIconSvg("custom")}
						</button>
						<div class=\"custom-tool-copy\">
							<div class=\"custom-tool-title-row\">
								<strong>${safeName}</strong>
								<span class=\"custom-tool-badge\">${safeStatus}</span>
							</div>
							<div class=\"custom-tool-meta\">${tool.language.toUpperCase()} • ${safeFunction}</div>
							<div class=\"custom-tool-meta\">Version ${safeVersion}${tool.websiteUrl ? ` • <a href=\"#\" data-open-tool-website=\"${escapeHtmlUnsafe(tool.websiteUrl)}\">Website</a>` : ""}</div>
							<div class=\"custom-tool-meta\">${safeAuthor}</div>
							${tool.codeHash ? `<div class=\"custom-tool-id\">sha256:${escapeHtmlUnsafe(tool.codeHash.slice(0, 16))}</div>` : ""}
							<div class=\"custom-tool-id\">${safeId}</div>
						</div>
					</div>
					<div class=\"custom-tool-actions\">
						${ownerActions}
						${consumerActions}
						${toolActionButtonHtml("delete-custom-tool", tool.id, `Delete`, "trash", true)}
					</div>
				</div>
			`;
		})
		.join("");
}

function renderUploadedRegistryCards(records: CustomToolRegistryRecord[]): string {
	if (!records.length) {
		return `
			<div class=\"custom-tool-empty\">
				<strong>No uploaded registry tools</strong>
				<span>Tools you publish remain manageable here even after you delete the local copy.</span>
			</div>
		`;
	}
	const localIds = new Set(cachedCustomTools.map((tool) => tool.id));
	return records
		.map((record) => {
			const safeId = escapeHtmlUnsafe(record.id);
			const safeName = escapeHtmlUnsafe(record.name);
			const safeFunction = escapeHtmlUnsafe(record.openai?.functionName || "");
			const safeVersion = escapeHtmlUnsafe(record.version || "0.1.0");
			const safeAuthor = escapeHtmlUnsafe(record.authorEmail);
			const installed = localIds.has(record.id);
			const installedTool = cachedCustomTools.find((tool) => tool.id === record.id);
			const canPush = Boolean(installedTool && shouldShowPushLocalUpdate(installedTool));
			return `
				<div class=\"custom-tool-item\" data-registry-tool-id=\"${safeId}\">
					<div class=\"custom-tool-main\">
						<div class=\"custom-tool-flow-icon\">${toolIconSvg("upload")}</div>
						<div class=\"custom-tool-copy\">
							<div class=\"custom-tool-title-row\">
								<strong>${safeName}</strong>
								<span class=\"custom-tool-badge\">Uploaded</span>
							</div>
							<div class=\"custom-tool-meta\">${record.language.toUpperCase()} • ${safeFunction}</div>
							<div class=\"custom-tool-meta\">Version ${safeVersion} • ${escapeHtmlUnsafe(record.visibility)}${record.websiteUrl ? ` • <a href=\"#\" data-open-tool-website=\"${escapeHtmlUnsafe(record.websiteUrl)}\">Website</a>` : ""}</div>
							<div class=\"custom-tool-meta\">${safeAuthor}</div>
							${record.releaseNotes ? `<div class=\"custom-tool-meta\">${escapeHtmlUnsafe(record.releaseNotes.slice(0, 160))}</div>` : ""}
							<div class=\"custom-tool-id\">${safeId}</div>
						</div>
					</div>
					<div class=\"custom-tool-actions\">
						${installed ? (canPush ? toolActionButtonHtml("publish-custom-tool", record.id, "Push local update", "upload") : "") : toolActionButtonHtml("install-uploaded-custom-tool", record.id, "Install locally", "download")}
						${toolActionButtonHtml("unpublish-custom-tool", record.id, "Take down", "unpublish")}
					</div>
				</div>
			`;
		})
		.join("");
}

function openCreateCustomToolModal(): void {
	customToolModal.open({
		title: "Create Custom Tool",
		html: `
			<div class=\"custom-tool-flow\">
				<div class=\"custom-tool-flow-head\">
					<div class=\"custom-tool-flow-icon\">${toolIconSvg("code")}</div>
					<div>
						<h3>Build a custom tool</h3>
						<p>Attach one source file, describe the function schema, and choose whether it stays local or goes to the registry.</p>
					</div>
				</div>

				<div class=\"custom-tool-form-grid\">
					<label>Tool Name
						<input id=\"custom-tool-name\" placeholder=\"My Useful Tool\" />
					</label>

					<label>Language
						<select id=\"custom-tool-language\">
							${CUSTOM_TOOL_LANGUAGES.map((language) => `<option value=\"${language.value}\">${language.label}</option>`).join("")}
						</select>
					</label>

					<label class=\"span-2\">Functionality
						<textarea id=\"custom-tool-functionality\" rows=\"3\" placeholder=\"Explain what this tool does.\"></textarea>
					</label>

					<label>Function Name
						<input id=\"custom-tool-function-name\" placeholder=\"weather_lookup\" />
					</label>

					<label>Version
						<input id=\"custom-tool-version\" placeholder=\"0.1.0\" value=\"0.1.0\" />
					</label>

					<label>Description
						<input id=\"custom-tool-description\" placeholder=\"Get weather data from a local script\" />
					</label>

					<label>Website
						<input id=\"custom-tool-website\" placeholder=\"https://example.com/tool-docs\" />
					</label>

					<div class=\"span-2 custom-tool-editor-block\">
						<div class=\"custom-tool-editor-head\">
							<strong>Assistant Parameters</strong>
							<button type=\"button\" id=\"custom-tool-params-mode-toggle\" class=\"custom-tool-mode-toggle\" data-mode=\"form\">Switch to JSON editor</button>
						</div>
						<div id=\"custom-tool-params-form-wrap\" class=\"custom-tool-editor-wrap\">
							<div id=\"custom-tool-params-form-rows\" class=\"custom-tool-structured-rows\"></div>
							<button type=\"button\" id=\"custom-tool-add-param-row\" class=\"custom-tool-add-row\">Add parameter</button>
						</div>
						<div id=\"custom-tool-params-json-wrap\" class=\"custom-tool-editor-wrap\" style=\"display:none;\">
							<textarea id=\"custom-tool-params\" rows=\"6\" placeholder='{\"type\":\"object\",\"properties\":{\"city\":{\"type\":\"string\"}},\"required\":[\"city\"]}'></textarea>
						</div>
					</div>

					<div class=\"span-2 custom-tool-editor-block\">
						<div class=\"custom-tool-editor-head\">
							<strong>Private User Inputs</strong>
							<button type=\"button\" id=\"custom-tool-user-inputs-mode-toggle\" class=\"custom-tool-mode-toggle\" data-mode=\"form\">Switch to JSON editor</button>
						</div>
						<div id=\"custom-tool-user-inputs-form-wrap\" class=\"custom-tool-editor-wrap\">
							<div id=\"custom-tool-user-inputs-form-rows\" class=\"custom-tool-structured-rows\"></div>
							<button type=\"button\" id=\"custom-tool-add-user-input-row\" class=\"custom-tool-add-row\">Add user input</button>
						</div>
						<div id=\"custom-tool-user-inputs-json-wrap\" class=\"custom-tool-editor-wrap\" style=\"display:none;\">
							<textarea id=\"custom-tool-user-inputs\" rows=\"4\" placeholder='${escapeHtmlUnsafe(customToolUserInputsPlaceholder())}'></textarea>
						</div>
					</div>

					<label class=\"span-2\">Release Notes
						<textarea id=\"custom-tool-release-notes\" rows=\"3\" placeholder=\"Initial release.\"></textarea>
					</label>

					<label>Code File
						<input id=\"custom-tool-file\" type=\"file\" />
					</label>

					<label>Visibility
						<select id=\"custom-tool-visibility\">
							<option value=\"private\">Private (local only)</option>
							<option value=\"unlisted\">Unlisted registry publish</option>
							<option value=\"public\">Public registry publish</option>
						</select>
					</label>
				</div>
			</div>
		`,
		actions: [
			{
				id: "create-custom-tool-submit",
				label: "Create Tool",
				onClick: async () => {
					const name = (document.getElementById("custom-tool-name") as HTMLInputElement | null)?.value?.trim() || "";
					const functionality =
						(document.getElementById("custom-tool-functionality") as HTMLTextAreaElement | null)?.value?.trim() || "";
					const language = (document.getElementById("custom-tool-language") as HTMLSelectElement | null)?.value || "javascript";
					const functionName =
						(document.getElementById("custom-tool-function-name") as HTMLInputElement | null)?.value?.trim() || "";
					const version =
						(document.getElementById("custom-tool-version") as HTMLInputElement | null)?.value?.trim() || "0.1.0";
					const openaiDescription =
						(document.getElementById("custom-tool-description") as HTMLInputElement | null)?.value?.trim() || "";
					const websiteUrl =
						(document.getElementById("custom-tool-website") as HTMLInputElement | null)?.value?.trim() || "";
					const releaseNotes =
						(document.getElementById("custom-tool-release-notes") as HTMLTextAreaElement | null)?.value?.trim() || "";
					const paramsRaw = (document.getElementById("custom-tool-params") as HTMLTextAreaElement | null)?.value?.trim() || "";
					const userInputsRaw = (document.getElementById("custom-tool-user-inputs") as HTMLTextAreaElement | null)?.value?.trim() || "";
					const paramMode =
						((document.getElementById("custom-tool-params-mode-toggle") as HTMLButtonElement | null)?.getAttribute("data-mode") as StructuredEditorMode) ||
						"form";
					const userInputsMode =
						((document.getElementById("custom-tool-user-inputs-mode-toggle") as HTMLButtonElement | null)?.getAttribute("data-mode") as StructuredEditorMode) ||
						"form";
					const visibility =
						(document.getElementById("custom-tool-visibility") as HTMLSelectElement | null)?.value || "private";
					const publish = visibility === "public" || visibility === "unlisted";
					const fileInput = document.getElementById("custom-tool-file") as HTMLInputElement | null;
					const file = fileInput?.files?.[0];
					if (!name || !functionality || !file) {
						showNotification({ type: "warning", message: "Name, functionality, and code file are required." });
						return;
					}
					let parameters: Record<string, unknown> | undefined = undefined;
					if (paramMode === "form") {
						parameters = assistantParamInputsToSchema(
							collectAssistantParamRows("custom-tool-params-form-rows"),
						);
					} else if (paramsRaw) {
						try {
							parameters = JSON.parse(paramsRaw) as Record<string, unknown>;
						} catch {
							showNotification({ type: "error", message: "Input parameter schema JSON is invalid." });
							return;
						}
					}
					let userInputs: CustomToolUserInput[] | undefined;
					if (userInputsMode === "form") {
						userInputs = collectUserInputRows("custom-tool-user-inputs-form-rows");
					} else {
						try {
							userInputs = parseCustomToolUserInputs(userInputsRaw);
						} catch (err) {
							showNotification({ type: "error", message: err instanceof Error ? err.message : "Private user inputs JSON is invalid." });
							return;
						}
					}
					const codeContent = await file.text();
					const result = await window.ollama.createCustomTool({
						name,
						functionality,
						version,
						releaseNotes,
						websiteUrl,
						language,
						codeFileName: file.name,
						codeContent,
						visibility,
						publishToRegistry: publish,
						openai: {
							functionName: functionName || undefined,
							description: openaiDescription || undefined,
							parameters,
						},
						userInputs,
					});
					if (!result?.ok) {
						showNotification({
							type: "error",
							message: result?.error || "Failed to create custom tool.",
						});
						return;
					}
					await refreshCustomTools();
					if (!enabledCustomToolIds.includes(result.manifest.id)) {
						enabledCustomToolIds = [...enabledCustomToolIds, result.manifest.id];
						toolSettings.setCustomToolIds(enabledCustomToolIds);
					}
					updateToolButtonActiveState();
					showNotification({ type: "success", message: "Custom tool created." });
					customToolModal.close();
					void openToolsManagerModal();
				},
			},
		],
	});
	setupCustomToolStructuredEditors({
		prefix: "custom-tool",
		initialParameters: { type: "object", properties: {}, required: [], additionalProperties: true },
		initialUserInputs: [],
	});
}

async function openEditCustomToolModal(toolId: string): Promise<void> {
	if (!isUuidToolId(toolId)) {
		showNotification({ type: "error", message: "Tool ID must be a UUID." });
		return;
	}
	const source = await window.ollama.getCustomToolSource(toolId);
	if (!source?.manifest) {
		showNotification({ type: "error", message: "Tool source was not found." });
		return;
	}
	const tool = source.manifest;
	if (!isToolOwnedByCurrentUser(tool)) {
		showNotification({ type: "warning", message: "Imported registry tools can be inspected or deleted, but only the author can edit them." });
		return;
	}
	const params = JSON.stringify(tool.openai?.parameters || { type: "object", properties: {} }, null, 2);
	const userInputs = JSON.stringify(tool.userInputs || [], null, 2);
	const originalVersion = tool.version || "0.1.0";
	let allowSemverBypass = false;
	customToolModal.open({
		title: "Edit Custom Tool",
		html: `
			<div class=\"custom-tool-flow\">
				<div class=\"custom-tool-flow-head\">
					<div class=\"custom-tool-flow-icon\">${toolIconSvg("edit")}</div>
					<div>
						<h3>${escapeHtmlUnsafe(tool.name)}</h3>
						<p>${escapeHtmlUnsafe(tool.id)}</p>
					</div>
				</div>
				<div class=\"custom-tool-form-grid\">
					<label>Tool Name
						<input id=\"edit-tool-name\" value=\"${escapeHtmlUnsafe(tool.name)}\" />
					</label>
					<label>Language
						<select id=\"edit-tool-language\">
							${CUSTOM_TOOL_LANGUAGES.map((language) => `<option value=\"${language.value}\" ${tool.language === language.value ? "selected" : ""}>${language.label}</option>`)
								.join("")}
						</select>
					</label>
					<label class=\"span-2\">Functionality
						<textarea id=\"edit-tool-functionality\" rows=\"3\">${escapeHtmlUnsafe(tool.functionality)}</textarea>
					</label>
					<label>Function Name
						<input id=\"edit-tool-function-name\" value=\"${escapeHtmlUnsafe(tool.openai?.functionName || "")}\" />
					</label>
					<label>Version
						<input id=\"edit-tool-version\" value=\"${escapeHtmlUnsafe(tool.version || "0.1.0")}\" />
					</label>
					<label>Visibility
						<select id=\"edit-tool-visibility\">
							${["private", "unlisted", "public"]
								.map((visibility) => `<option value=\"${visibility}\" ${tool.visibility === visibility ? "selected" : ""}>${visibility}</option>`)
								.join("")}
						</select>
					</label>
					<label class=\"span-2\">Description
						<input id=\"edit-tool-description\" value=\"${escapeHtmlUnsafe(tool.openai?.description || "")}\" />
					</label>
					<label>Website
						<input id=\"edit-tool-website\" value=\"${escapeHtmlUnsafe(tool.websiteUrl || "")}\" />
					</label>
					<label>Code File Name
						<input id=\"edit-tool-code-file\" value=\"${escapeHtmlUnsafe(tool.codeFile)}\" readonly />
					</label>
					<div class=\"span-2 custom-tool-editor-block\">
						<div class=\"custom-tool-editor-head\">
							<strong>Assistant Parameters</strong>
							<button type=\"button\" id=\"edit-tool-params-mode-toggle\" class=\"custom-tool-mode-toggle\" data-mode=\"form\">Switch to JSON editor</button>
						</div>
						<div id=\"edit-tool-params-form-wrap\" class=\"custom-tool-editor-wrap\">
							<div id=\"edit-tool-params-form-rows\" class=\"custom-tool-structured-rows\"></div>
							<button type=\"button\" id=\"edit-tool-add-param-row\" class=\"custom-tool-add-row\">Add parameter</button>
						</div>
						<div id=\"edit-tool-params-json-wrap\" class=\"custom-tool-editor-wrap\" style=\"display:none;\">
							<textarea id=\"edit-tool-params\" rows=\"6\">${escapeHtmlUnsafe(params)}</textarea>
						</div>
					</div>
					<div class=\"span-2 custom-tool-editor-block\">
						<div class=\"custom-tool-editor-head\">
							<strong>Private User Inputs</strong>
							<button type=\"button\" id=\"edit-tool-user-inputs-mode-toggle\" class=\"custom-tool-mode-toggle\" data-mode=\"form\">Switch to JSON editor</button>
						</div>
						<div id=\"edit-tool-user-inputs-form-wrap\" class=\"custom-tool-editor-wrap\">
							<div id=\"edit-tool-user-inputs-form-rows\" class=\"custom-tool-structured-rows\"></div>
							<button type=\"button\" id=\"edit-tool-add-user-input-row\" class=\"custom-tool-add-row\">Add user input</button>
						</div>
					<div id=\"edit-tool-user-inputs-json-wrap\" class=\"custom-tool-editor-wrap\" style=\"display:none;\">
						<textarea id=\"edit-tool-user-inputs\" rows=\"4\">${escapeHtmlUnsafe(userInputs)}</textarea>
					</div>
					</div>
					<label class=\"span-2\">Release Notes
						<textarea id=\"edit-tool-release-notes\" rows=\"3\">${escapeHtmlUnsafe(tool.releaseNotes || "")}</textarea>
					</label>
					<label class=\"span-2\">Source Code
						<textarea id=\"edit-tool-code\" class=\"custom-tool-code-editor\" rows=\"12\">${escapeHtmlUnsafe(source.code || "")}</textarea>
					</label>
				</div>
			</div>
		`,
		actions: [
			{
				id: "edit-custom-tool-save",
				label: "Save",
				onClick: async () => {
					let parameters: Record<string, unknown> | undefined;
					const paramsRaw = (document.getElementById("edit-tool-params") as HTMLTextAreaElement | null)?.value?.trim() || "";
					const paramMode =
						((document.getElementById("edit-tool-params-mode-toggle") as HTMLButtonElement | null)?.getAttribute("data-mode") as StructuredEditorMode) ||
						"form";
					if (paramMode === "form") {
						parameters = assistantParamInputsToSchema(
							collectAssistantParamRows("edit-tool-params-form-rows"),
						);
					} else if (paramsRaw) {
						try {
							parameters = JSON.parse(paramsRaw) as Record<string, unknown>;
						} catch {
							showNotification({ type: "error", message: "Input parameter schema JSON is invalid." });
							return;
						}
					}
					let userInputs: CustomToolUserInput[] | undefined;
					const userInputsMode =
						((document.getElementById("edit-tool-user-inputs-mode-toggle") as HTMLButtonElement | null)?.getAttribute("data-mode") as StructuredEditorMode) ||
						"form";
					if (userInputsMode === "form") {
						userInputs = collectUserInputRows("edit-tool-user-inputs-form-rows");
					} else {
						try {
							userInputs = parseCustomToolUserInputs((document.getElementById("edit-tool-user-inputs") as HTMLTextAreaElement | null)?.value || "");
						} catch (err) {
							showNotification({ type: "error", message: err instanceof Error ? err.message : "Private user inputs JSON is invalid." });
							return;
						}
					}
					const nextVersion = (document.getElementById("edit-tool-version") as HTMLInputElement | null)?.value?.trim() || "0.1.0";
					if (!allowSemverBypass && compareSemver(nextVersion, originalVersion) <= 0) {
						const actions = document.querySelector("#custom-tool-modal .modal-actions");
						let warning = document.getElementById("edit-tool-semver-warning");
						if (!warning && actions) {
							warning = document.createElement("div");
							warning.id = "edit-tool-semver-warning";
							warning.className = "custom-tool-save-warning";
							actions.appendChild(warning);
						}
						if (warning) {
							warning.textContent = `Version has not increased (${originalVersion} -> ${nextVersion}). Click Save again to continue anyway.`;
						}
						allowSemverBypass = true;
						return;
					}
					const result = await window.ollama.updateCustomTool({
						id: toolId,
						name: (document.getElementById("edit-tool-name") as HTMLInputElement | null)?.value?.trim(),
						functionality: (document.getElementById("edit-tool-functionality") as HTMLTextAreaElement | null)?.value?.trim(),
						version: (document.getElementById("edit-tool-version") as HTMLInputElement | null)?.value?.trim(),
						releaseNotes: (document.getElementById("edit-tool-release-notes") as HTMLTextAreaElement | null)?.value?.trim(),
						websiteUrl: (document.getElementById("edit-tool-website") as HTMLInputElement | null)?.value?.trim(),
						language: (document.getElementById("edit-tool-language") as HTMLSelectElement | null)?.value,
						codeContent: (document.getElementById("edit-tool-code") as HTMLTextAreaElement | null)?.value || "",
						visibility: (document.getElementById("edit-tool-visibility") as HTMLSelectElement | null)?.value,
						openai: {
							functionName: (document.getElementById("edit-tool-function-name") as HTMLInputElement | null)?.value?.trim(),
							description: (document.getElementById("edit-tool-description") as HTMLInputElement | null)?.value?.trim(),
							parameters,
						},
						userInputs,
					});
					if (!result?.ok) {
						showNotification({ type: "error", message: result?.error || "Failed to save tool." });
						return;
					}
					await refreshCustomTools();
					updateToolButtonActiveState();
					showNotification({ type: "success", message: "Tool updated." });
					customToolModal.close();
					void openToolsManagerModal();
				},
			},
		],
	});
	setupCustomToolStructuredEditors({
		prefix: "edit-tool",
		initialParameters: tool.openai?.parameters || { type: "object", properties: {}, required: [], additionalProperties: true },
		initialUserInputs: tool.userInputs || [],
	});
}

function openImportCustomToolModal(prefillId = ""): void {
	const safePrefill = escapeHtmlUnsafe(prefillId);
	let fetchToken = 0;
	const runPreviewFetch = async () => {
		const id = (document.getElementById("custom-tool-import-id") as HTMLInputElement | null)?.value?.trim() || "";
		const preview = document.getElementById("custom-tool-import-preview") as HTMLDivElement | null;
		if (!preview) return;
		if (!id) {
			preview.innerHTML = "";
			return;
		}
		if (!isUuidToolId(id)) {
			preview.textContent = "Tool ID must be a UUID.";
			return;
		}
		const token = ++fetchToken;
		preview.textContent = "Loading...";
		const record = await window.ollama.getCustomToolRegistryItem(id);
		if (token !== fetchToken) return;
		if (!record) {
			preview.textContent = "Tool not found.";
			return;
		}
		const safeName = escapeHtmlUnsafe(record.name);
		const safeId = escapeHtmlUnsafe(record.id);
		const safeAuthor = escapeHtmlUnsafe(record.authorEmail);
		const safeLang = escapeHtmlUnsafe(record.language);
		const safeVersion = escapeHtmlUnsafe(record.version || "0.1.0");
		const safeWebsite = escapeHtmlUnsafe(record.websiteUrl || "");
		const safeRuntime = escapeHtmlUnsafe((record.requirements.runtime || []).join(", ") || "none");
		const safeBuild = escapeHtmlUnsafe((record.requirements.build || []).join(", ") || "none");
		preview.innerHTML = `
			<div class=\"custom-tool-preview-row\"><strong>${safeName}</strong></div>
			<div class=\"custom-tool-preview-row custom-tool-preview-id\">${safeId}</div>
			<div class=\"custom-tool-preview-row\">Author: ${safeAuthor}</div>
			<div class=\"custom-tool-preview-row\">Language: ${safeLang}</div>
			<div class=\"custom-tool-preview-row\">Version: ${safeVersion}</div>
			${safeWebsite ? `<div class=\"custom-tool-preview-row\">Website: <a href=\"javascript:window.utils.web_open('${safeWebsite}')\">${safeWebsite}</a></div>` : ""}
			<div class=\"custom-tool-preview-row\">Runtime: ${safeRuntime}</div>
			<div class=\"custom-tool-preview-row\">Build: ${safeBuild}</div>
		`;
	};
	customToolModal.close();
	customToolModal.open({
		title: "Import Tool by ID",
		html: `
			<div class=\"custom-tool-form\">
				<label>Tool ID</label>
				<input id=\"custom-tool-import-id\" placeholder=\"00000000-0000-0000-0000-000000000000\" value=\"${safePrefill}\" />
				<div id=\"custom-tool-import-preview\" class=\"custom-tool-preview\"></div>
			</div>
		`,
		actions: [
			{
				id: "custom-tool-import-preview-btn",
				label: "Fetch Info",
				onClick: runPreviewFetch,
			},
			{
				id: "custom-tool-import-btn",
				label: "Import",
				onClick: async () => {
					const id = (document.getElementById("custom-tool-import-id") as HTMLInputElement | null)?.value?.trim() || "";
					if (!id) {
						showNotification({ type: "warning", message: "Tool ID is required." });
						return;
					}
					if (!isUuidToolId(id)) {
						showNotification({ type: "warning", message: "Tool ID must be a UUID." });
						return;
					}
					const result = await window.ollama.importCustomTool(id);
					if (!result?.ok) {
						showNotification({ type: "error", message: result?.error || "Failed to import tool." });
						return;
					}
					await refreshCustomTools();
					if (!enabledCustomToolIds.includes(result.manifest.id)) {
						enabledCustomToolIds = [...enabledCustomToolIds, result.manifest.id];
						toolSettings.setCustomToolIds(enabledCustomToolIds);
					}
					updateToolButtonActiveState();
					showNotification({ type: "success", message: "Tool imported." });
					customToolModal.close();
					void openToolsManagerModal();
				},
			},
		],
	});
	const importInput = document.getElementById("custom-tool-import-id") as HTMLInputElement | null;
	if (importInput) {
		importInput.addEventListener("input", () => {
			void runPreviewFetch();
		});
		if (importInput.value.trim()) {
			void runPreviewFetch();
		}
	}
}

async function openToolsManagerModal(prefillImportId = ""): Promise<void> {
	await refreshCustomTools();
	const localTools = cachedCustomTools.filter((tool) => !tool.registry);
	const registryTools = cachedCustomTools.filter((tool) => tool.registry);
	customToolModal.open({
		title: "Tools",
		html: `
			<div class=\"tools-modal-grid\">
				<div class=\"tools-modal-hero\">
					<div>
						<h3>Tools</h3>
						<p>Enable capabilities for chat, create local tools, or manage tools you have installed and published.</p>
					</div>
					<div class=\"tools-modal-count\">${getEnabledToolCount()} enabled</div>
				</div>
				<div class=\"tools-flow-grid\">
					<button id=\"tools-create-custom-btn\" class=\"tools-flow-card\" type=\"button\">
						<span>${toolIconSvg("code")}</span>
						<strong>Create</strong>
						<small>Build a local tool from a source file.</small>
					</button>
					<button id=\"tools-import-custom-btn\" class=\"tools-flow-card\" type=\"button\">
						<span>${toolIconSvg("upload")}</span>
						<strong>Import</strong>
						<small>Install a tool by UUID.</small>
					</button>
					<button id=\"tools-browse-web-btn\" class=\"tools-flow-card\" type=\"button\">
						<span>${toolIconSvg("search")}</span>
						<strong>Browse</strong>
						<small>Open the website tool catalog.</small>
					</button>
				</div>
				<div class=\"tools-modal-section\">
					<h4>Built-in Tools</h4>
					<div class=\"tools-modal-buttons icon-grid\">
						${builtInToolToggleHtml("webSearch", "Web Search", "search", searchEnabled)}
						${builtInToolToggleHtml("imageGen", "Image Generation", "image", imgEnabled)}
						${builtInToolToggleHtml("videoGen", "Video Generation", "video", videoEnabled)}
						${builtInToolToggleHtml("audioGen", "Music/SFX Generation", "audio", audioEnabled)}
						${builtInToolToggleHtml("presentationGen", "PowerPoint Generation", "presentation", presentationEnabled)}
					</div>
				</div>
				<div class=\"tools-modal-section\">
					<h4>Local Custom Tools</h4>
					${renderCustomToolCards(localTools, "No local tools", "Create a tool from a source file on this device.")}
				</div>
				<div class=\"tools-modal-section\">
					<h4>Registry Tools</h4>
					${renderCustomToolCards(registryTools, "No registry tools installed", "Import tools by UUID or publish one of your local tools.")}
				</div>
				<div class=\"tools-modal-section\">
					<h4>My Uploaded Tools</h4>
					${renderUploadedRegistryCards(cachedMyUploadedRegistryRecords)}
				</div>
			</div>
		`,
		actions: [],
	});

	document.querySelectorAll<HTMLElement>("[data-toggle-built-in]").forEach((btn) => {
		btn.addEventListener("click", () => {
			const key = btn.getAttribute("data-toggle-built-in");
			if (
				key !== "webSearch" &&
				key !== "imageGen" &&
				key !== "videoGen" &&
				key !== "audioGen" && key !== "presentationGen"
			) {
				return;
			}
			const nextEnabled = !btn.classList.contains("active");
			const applied = setToolEnableState(key, nextEnabled);
			if (!applied) return;
			btn.classList.toggle("active", nextEnabled);
			btn.setAttribute("aria-pressed", String(nextEnabled));
			updateToolButtonActiveState();
		});
	});

	document.querySelectorAll<HTMLElement>("[data-toggle-custom-tool]").forEach((btn) => {
		btn.addEventListener("click", () => {
			const toolId = btn.getAttribute("data-toggle-custom-tool");
			if (!toolId) return;
			const enabled = enabledCustomToolIds.includes(toolId);
			if (!enabled && !toolsSupportedInUi) {
				showToolsUnsupportedModal();
				return;
			}
			if (enabled) {
				enabledCustomToolIds = enabledCustomToolIds.filter((id) => id !== toolId);
			} else {
				enabledCustomToolIds = [...enabledCustomToolIds, toolId];
			}
			toolSettings.setCustomToolIds(enabledCustomToolIds);
			btn.classList.toggle("active", !enabled);
			btn.setAttribute("aria-pressed", String(!enabled));
			updateToolButtonActiveState();
		});
	});

	document.querySelectorAll<HTMLElement>("[data-edit-custom-tool]").forEach((btn) => {
		btn.addEventListener("click", () => {
			const toolId = btn.getAttribute("data-edit-custom-tool");
			if (!toolId) return;
			void openEditCustomToolModal(toolId);
		});
	});

	document.querySelectorAll<HTMLElement>("[data-publish-custom-tool]").forEach((btn) => {
		btn.addEventListener("click", async () => {
			const toolId = btn.getAttribute("data-publish-custom-tool");
			if (!toolId) return;
			const tool = cachedCustomTools.find((item) => item.id === toolId);
			if (tool && !isToolOwnedByCurrentUser(tool)) {
				showNotification({ type: "warning", message: "Only the author can update a registry tool." });
				return;
			}
			if (!tool) return;
			const record = getRegistryRecordForTool(tool.id);
			const localVersion = tool.version || "0.1.0";
			const registryVersion = record?.version || "0.1.0";
			if (tool.published && compareSemver(localVersion, registryVersion) <= 0) {
				showNotification({
					type: "warning",
					message: `Local version (${localVersion}) must be higher than registry version (${registryVersion}) to push an update.`,
				});
				return;
			}
			const localSource = await window.ollama.getCustomToolSource(tool.id);
			const registrySource = tool.published ? await window.ollama.getCustomToolRegistrySource(tool.id) : null;
			const diffSummary = buildCodeDiffSummary(registrySource?.code || "", localSource?.code || "");
			customToolModal.open({
				title: tool.published ? "Push Local Update" : "Publish Tool",
				html: `
					<div class="custom-tool-run-review">
						<p><strong>${escapeHtmlUnsafe(tool.name)}</strong></p>
						<p>Version: ${escapeHtmlUnsafe(localVersion)}${tool.published ? ` (registry: ${escapeHtmlUnsafe(registryVersion)})` : ""}</p>
						<details open>
							<summary>Source diff overview</summary>
							<pre>${escapeHtmlUnsafe(diffSummary)}</pre>
						</details>
					</div>
				`,
				actions: [
					{
						id: "confirm-publish-custom-tool",
						label: tool.published ? "Push Update" : "Publish",
						onClick: async () => {
							const result = await window.ollama.publishCustomTool(toolId);
							if (!result?.ok) {
								showNotification({ type: "error", message: result?.error || "Failed to publish tool." });
								return;
							}
							showNotification({ type: "success", message: tool.published ? "Local update pushed." : "Tool published." });
							await refreshCustomTools();
							customToolModal.close();
							void openToolsManagerModal();
						},
					},
				],
			});
		});
	});

	document.querySelectorAll<HTMLElement>("[data-unpublish-custom-tool]").forEach((btn) => {
		btn.addEventListener("click", async () => {
			const toolId = btn.getAttribute("data-unpublish-custom-tool");
			if (!toolId) return;
			const tool = cachedCustomTools.find((item) => item.id === toolId);
			const uploadedRecord = cachedMyUploadedRegistryRecords.find((item) => item.id === toolId);
			if (!tool && !uploadedRecord) return;
			if (tool && !isToolOwnedByCurrentUser(tool)) {
				showNotification({ type: "warning", message: "Only the author can take down a registry tool." });
				return;
			}
			const toolName = tool?.name || uploadedRecord?.name || toolId;
			customToolModal.close();
			modal.open({
				title: "Take Down Tool",
				text: `Are you sure you want to take down "${toolName}" from the public registry? This will not delete the local tool on your device, but it will no longer be available for other users to install.`,
				actions: [
					{
						id: "cancel-unpublish-custom-tool",
						label: "Cancel",
						onClick: () => {
							modal.close();
							void openToolsManagerModal();
						}
					},
					{
						id: "confirm-unpublish-custom-tool",
						label: "Take Down",
						onClick: async () => {
							const result = await window.ollama.deleteRegistryCustomTool(toolId);
							if (!result?.ok) {
								showNotification({ type: "error", message: result?.error || "Failed to take down tool." });
								modal.close();
								return;
							}
							showNotification({ type: "success", message: "Tool taken down from registry." });
							await refreshCustomTools();
							modal.close();
							void openToolsManagerModal();
						},
					},
				],
			});
		});
	});

	document.querySelectorAll<HTMLElement>("[data-install-uploaded-custom-tool]").forEach((btn) => {
		btn.addEventListener("click", async () => {
			const toolId = btn.getAttribute("data-install-uploaded-custom-tool");
			if (!toolId) return;
			const result = await window.ollama.importCustomTool(toolId);
			if (!result?.ok) {
				showNotification({ type: "error", message: result?.error || "Failed to install registry tool." });
				return;
			}
			showNotification({ type: "success", message: "Registry tool installed locally." });
			await refreshCustomTools();
			void openToolsManagerModal();
		});
	});

	document.querySelectorAll<HTMLElement>("[data-refresh-custom-tool]").forEach((btn) => {
		btn.addEventListener("click", async () => {
			const toolId = btn.getAttribute("data-refresh-custom-tool");
			if (!toolId) return;
			const tool = cachedCustomTools.find((item) => item.id === toolId);
			if (!tool) return;
			customToolModal.close();
			modal.open({
				title: "Install Latest Registry Copy",
				text: `This will overwrite the local copy of "${tool.name}" with the latest version from the registry. Are you sure you want to continue?`,
				actions: [
					{
						id: "cancel-refresh-custom-tool",
						label: "Cancel",
						onClick: () => {
							modal.close();
							void openToolsManagerModal();
						}
					},
					{
						id: "confirm-refresh-custom-tool",
						label: "Install",
						onClick: async () => {
							const result = await window.ollama.importCustomTool(toolId);
							if (!result?.ok) {
								showNotification({ type: "error", message: result?.error || "Failed to install latest tool." });
								modal.close();
								return;
							}
							showNotification({ type: "success", message: "Latest registry copy installed." });
							await refreshCustomTools();
							modal.close();
							void openToolsManagerModal();
						}
					},
				],
			});

		});
	});

	document.querySelectorAll<HTMLElement>("[data-delete-custom-tool]").forEach((btn) => {
		btn.addEventListener("click", async () => {
			const toolId = btn.getAttribute("data-delete-custom-tool");
			if (!toolId) return;
			const tool = cachedCustomTools.find((item) => item.id === toolId);
			if (!tool) return;
			customToolModal.close();
			modal.open({
				title: "Delete Custom Tool",
				text: `Are you sure you want to delete "${tool.name}" from this device? This action cannot be undone.`,
				actions: [
					{
						id: "cancel-delete-custom-tool",
						label: "Cancel",
						onClick: () => {
							modal.close();
							void openToolsManagerModal();
						}
					},
					{
						id: "confirm-delete-custom-tool",
						label: "Delete",
						onClick: async () => {
							const result = await window.ollama.deleteCustomTool(toolId);
							if (!result?.ok) {
								void showNotification({ type: "error", message: result?.error || "Failed to delete tool." });
								modal.close();
								return;
							}
							enabledCustomToolIds = enabledCustomToolIds.filter((id) => id !== toolId);
							toolSettings.setCustomToolIds(enabledCustomToolIds);
							await refreshCustomTools();
							updateToolButtonActiveState();
							showNotification({ type: "success", message: "Tool deleted." });
							modal.close();
							void openToolsManagerModal();
						}
					},
				],
			});
		});
	});

	document.getElementById("tools-create-custom-btn")?.addEventListener("click", () => {
		openCreateCustomToolModal();
	});

	document.getElementById("tools-import-custom-btn")?.addEventListener("click", () => {
		openImportCustomToolModal(prefillImportId);
	});

	document.getElementById("tools-browse-web-btn")?.addEventListener("click", () => {
		void window.utils.web_open("https://inference.js.org/tools.html");
	});

	document.querySelectorAll<HTMLElement>("[data-open-tool-website]").forEach((link) => {
		link.addEventListener("click", (event) => {
			event.preventDefault();
			const url = link.getAttribute("data-open-tool-website");
			if (url) void window.utils.web_open(url);
		});
	});
}

const unsubscribeToolSettings = toolSettings.onSettingsChange((settings) => {
	searchEnabled = settings.webSearch;
	imgEnabled = settings.imageGen;
	videoEnabled = settings.videoGen;
	audioEnabled = settings.audioGen;
	presentationEnabled = settings.presentationGen;
	searchEngine = settings.searchEngines;
	enabledCustomToolIds = settings.customToolIds || [];
	currentToolSettings = settings;
	updateToolButtonActiveState();
});

const actionBtn = document.getElementById("send");

let isStreaming = false;
let autoScroll = true;

function isChatBoxAtBottom() {
	return chatBox.scrollHeight - chatBox.scrollTop - chatBox.clientHeight < 5;
}

chatBox.addEventListener("scroll", () => {
	if (isChatBoxAtBottom()) {
		autoScroll = true;
	} else {
		autoScroll = false;
	}
});

toolsBtn?.addEventListener("click", () => {
	void openToolsManagerModal();
});
toolsBtnMini?.addEventListener("click", () => {
	void openToolsManagerModal();
});

void refreshCustomTools();
updateToolButtonActiveState();

// ─── Attached-file state ──────────────────────────────────────────────────────

let attachedFiles: AttachedFile[] = [];

function parseImageDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
	const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
	if (!match) return null;
	return { mimeType: match[1], base64: match[2] };
}

function attachSnipImage(payload: { dataUrl: string; width?: number; height?: number }): void {
	const parsed = parseImageDataUrl(payload.dataUrl);
	if (!parsed) {
		showNotification({
			message: "Failed to attach snipped image.",
			type: "warning",
		});
		return;
	}

	attachedFiles.push({
		type: "image",
		name: `screen-snip-${Date.now()}.png`,
		mimeType: parsed.mimeType,
		base64: parsed.base64,
	});
	renderFileIndicator();
	textarea.focus();
	showNotification({
		message: "Screen snip attached.",
		type: "success",
	});
}

window.snip?.onImage?.((payload) => {
	if (!payload?.dataUrl) return;
	attachSnipImage(payload);
});

let attachMenuEl: HTMLDivElement | null = null;
let attachMenuDocHandler: ((event: MouseEvent) => void) | null = null;
let attachMenuKeyHandler: ((event: KeyboardEvent) => void) | null = null;

function canUploadImages(): boolean {
	const modelValue = lightningEnabled ? LIGHTNING_MODEL_VALUE : modelSelect.value;
	return modelSupportsVisionForRequest(modelValue);
}

function ensureAttachMenu(): HTMLDivElement {
	if (attachMenuEl) return attachMenuEl;
	const menu = document.createElement("div");
	menu.id = "attach-context-menu";
	menu.className = "context-menu hidden";
	menu.style.width = "190px";
	document.body.appendChild(menu);
	attachMenuEl = menu;
	return menu;
}

function closeAttachMenu(): void {
	if (!attachMenuEl) return;
	attachMenuEl.classList.add("hidden");
	if (attachMenuDocHandler) {
		document.removeEventListener("click", attachMenuDocHandler);
		attachMenuDocHandler = null;
	}
	if (attachMenuKeyHandler) {
		document.removeEventListener("keydown", attachMenuKeyHandler);
		attachMenuKeyHandler = null;
	}
}

function openAttachMenu(): void {
	const menu = ensureAttachMenu();
	menu.innerHTML = "";

	const addItem = (label: string, onClick: () => void) => {
		const item = document.createElement("div");
		item.className = "context-item";
		item.textContent = label;
		item.addEventListener("click", (event) => {
			event.preventDefault();
			event.stopPropagation();
			closeAttachMenu();
			onClick();
		});
		menu.appendChild(item);
	};

	addItem("📄 File", () => fileInput.click());
	if (canUploadImages()) {
		addItem("🖼️ Image", () => imageInput?.click());
	}
	if (isMediaLibraryAvailable()) {
		addItem("🗂️ Media library", () => {
			void openMediaPicker({
				title: "Add from media library",
				onSelect: async (items) => {
					for (const item of items) {
						const attachment = await mediaItemToAttachment(item);
						if (attachment) attachedFiles.push(attachment as AttachedFile);
					}
					renderFileIndicator();
				},
			});
		});
	}

	menu.classList.remove("hidden");

	const btnRect = attachBtn.getBoundingClientRect();
	const menuRect = menu.getBoundingClientRect();

	let left = btnRect.left + window.scrollX;
	let top = btnRect.top + window.scrollY - menuRect.height - 8;

	if (top < 8) {
		top = btnRect.bottom + window.scrollY + 8;
	}

	if (left + menuRect.width > window.innerWidth - 8) {
		left = Math.max(8, window.innerWidth - menuRect.width - 8);
	}

	menu.style.left = `${left}px`;
	menu.style.top = `${top}px`;

	attachMenuDocHandler = (event: MouseEvent) => {
		const target = event.target as Node | null;
		if (!target) {
			closeAttachMenu();
			return;
		}
		if (menu.contains(target)) return;
		closeAttachMenu();
	};

	attachMenuKeyHandler = (event: KeyboardEvent) => {
		if (event.key === "Escape") {
			event.preventDefault();
			closeAttachMenu();
		}
	};

	queueMicrotask(() => {
		if (!attachMenuEl || attachMenuEl.classList.contains("hidden")) return;
		if (attachMenuDocHandler) document.addEventListener("click", attachMenuDocHandler);
		if (attachMenuKeyHandler)
			document.addEventListener("keydown", attachMenuKeyHandler);
	});
}

function toggleAttachMenu(): void {
	const menu = ensureAttachMenu();
	const isOpen = !menu.classList.contains("hidden");
	if (isOpen) closeAttachMenu();
	else openAttachMenu();
}

attachBtn.addEventListener("click", (event) => {
	event.preventDefault();
	event.stopPropagation();
	toggleAttachMenu();
});

fileInput.addEventListener("change", async (e) => {
	const files = Array.from((e.target as HTMLInputElement).files ?? []);
	for (const file of files) {
		if (isNonSvgImageFile(file)) {
			const visionAvailable = canUploadImages();
			showNotification({
				message: visionAvailable
					? `Image "${file.name}" must be uploaded via "Upload image".`
					: `Image "${file.name}" cannot be attached — the selected model does not support vision.`,
				type: "warning",
			});
			continue;
		}

		const text = await file.text();
		if (isSvgFile(file)) {
			attachedFiles.push({
				type: "text",
				name: file.name,
				content: text,
				previewMimeType: "image/svg+xml",
				previewDataUrl: svgTextToPreviewDataUrl(text),
			});
		} else {
			attachedFiles.push({ type: "text", name: file.name, content: text });
		}
	}
	fileInput.value = "";
	renderFileIndicator();
});

imageInput?.addEventListener("change", async (e) => {
	const modelValue = lightningEnabled ? LIGHTNING_MODEL_VALUE : modelSelect.value;
	if (!modelSupportsVisionForRequest(modelValue)) {
		showNotification({
			message: "The selected model does not support image input.",
			type: "warning",
		});
		(imageInput as HTMLInputElement).value = "";
		return;
	}

	const files = Array.from((e.target as HTMLInputElement).files ?? []);
	for (const file of files) {
		if (!file.type.startsWith("image/") && !isRasterImageFile(file.name) && !isSvgFile(file)) {
			showNotification({
				message: `Only image files are supported (got "${file.name}").`,
				type: "warning",
			});
			continue;
		}

		try {
			const { base64, mimeType } = await readFileAsBase64(file);
			attachedFiles.push({ type: "image", name: file.name, mimeType, base64 });
		} catch (err: any) {
			showNotification({
				message: `Failed to read image "${file.name}": ${String(err)}`,
				type: "error",
			});
		}
	}

	(imageInput as HTMLInputElement).value = "";
	renderFileIndicator();
});

function buildUserMessageContent(
	promptText: string,
	files: AttachedFile[],
): string | UserContentPart[] {
	const textFiles = files.filter((f): f is AttachedTextFile => f.type === "text");
	const imageFiles = files.filter((f): f is AttachedImageFile => f.type === "image");

	const fileBlock = formatAttachedTextFiles(textFiles);
	const fullText = promptText + (fileBlock ? "\n\n" + fileBlock : "");

	if (imageFiles.length === 0) {
		return fullText;
	}

	const parts: UserContentPart[] = [{ type: "text", text: fullText }];
	for (const img of imageFiles) {
		parts.push({
			type: "image_url",
			image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
		});
	}
	return parts;
}

function extractAttachedTextFiles(content: string): Array<{ name: string; content: string }> {
	if (typeof content !== "string") return [];
	const files = [];
	const re = /<details><summary>([^<]+?)<\/summary>\s*```(?:\w*)\n([\s\S]*?)\n```\s*<\/details>/g;
	let match;
	while ((match = re.exec(content)) !== null) {
		files.push({ name: match[1].trim(), content: match[2] });
	}
	return files;
}

function stripAttachedDetailsBlocks(text: string): string {
	if (typeof text !== "string") return "";
	return text
		.replace(/<details><summary>Attached Files<\/summary>[\s\S]*?<\/details>/g, "")
		.replace(/<details><summary>[^<]+?<\/summary>[\s\S]*?<\/details>/g, "")
		.trim();
}

function parseDataUrl(url: string): { mimeType: string; base64: string } {
	const matched = String(url || "").match(/^data:([^;,]+);base64,(.+)$/);
	if (!matched) return { mimeType: "image/png", base64: "" };
	return { mimeType: matched[1], base64: matched[2] };
}

function formatAttachedTextFiles(files: AttachedTextFile[]): string {
	if (files.length === 0) return "";

	let output = `<details><summary>Attached Files</summary>\n\n`;
	for (const file of files) {
		output += `\n<details><summary>${file.name}</summary>\n\n`;
		output += "```\n" + file.content + "\n```\n";
		output += `\n</details>\n`;
	}
	output += `\n</details>\n`;
	return output;
}

/** @deprecated Use buildUserMessageContent instead. */
function formatAttachedFiles(files: AttachedFile[]): string {
	const textFiles = files.filter((f): f is AttachedTextFile => f.type === "text");
	return formatAttachedTextFiles(textFiles);
}

async function pullModel(name: string): Promise<void> {
	try {
		await window.ollama.pullModel(name);
		showNotification({
			message: `Model pulled: ${name}`,
			type: "success",
			actions: [{ label: "Ok", onClick: () => void 0 }],
		});
	} catch (err: any) {
		showNotification({
			message: `Error pulling model: ${err.message}`,
			type: "error",
		});
	}
}

window.ollama.onPullProgress(
	({ model, output }: { model: string; output: string }) => {
		const container = document.getElementById("notification-container");
		if (!container) return;

		let box = container.querySelector(
			`[data-model="${model}"]`,
		) as HTMLElement | null;

		if (!box) {
			box = document.createElement("div");
			box.className = "notification info";
			box.dataset.model = model;

			const close = document.createElement("button");
			close.className = "close-btn";
			close.textContent = "×";
			close.onclick = () => box?.remove();

			const msg = document.createElement("div");
			msg.className = "message";
			msg.innerHTML = `<strong>Pulling ${model}</strong><pre></pre>`;

			box.appendChild(close);
			box.appendChild(msg);
			container.appendChild(box);
		}

		const pre = box.querySelector("pre");
		const clean = stripAnsi(output);

		if (pre) {
			pre.textContent = clean.includes("\r")
				? (clean.split("\r").pop() ?? "")
				: clean;
		}

		if (/successfully pulled/i.test(clean)) {
			const actions = document.createElement("div");
			actions.className = "actions";
			const finishBtn = document.createElement("button");
			finishBtn.textContent = "Finish";
			finishBtn.onclick = () => {
				box?.remove();
				location.reload();
			};
			actions.appendChild(finishBtn);
			box.appendChild(actions);
		}
	},
);

async function autoNameSession(
	model: string,
	prompt: string,
	sessionId: string,
	clientUrl?: string,
): Promise<string> {
	console.log("[autoNameSession] Called with:", { model, prompt, sessionId });

	let title: string;
	try {
		title = await window.ollama.autoNameSession(model, prompt, clientUrl);
	} catch (err) {
		console.error("[autoNameSession] IPC error:", err);
		title = new Date().toLocaleString();
	}

	if (
		(title.startsWith('"') && title.endsWith('"')) ||
		(title.startsWith("'") && title.endsWith("'"))
	) {
		title = title.slice(1, -1).trim();
	}

	console.log("[autoNameSession] Received title:", title);

	sessions[sessionId].name = title;
	window.ollama.save(sessions);

	window.auth.getSession().then(async (auth) => {
		if (isSyncEnabled() && auth?.session?.isAuthenticated) {
			await safeCallRemote(() => window.sync.saveAllSessions(sessions));
		}
		scheduleRenderSessionList();
	});

	scheduleRenderSessionList();
	console.log("[autoNameSession] Session name set and UI updated.");

	return title;
}

form.addEventListener("submit", async (e) => {
	e.preventDefault();
	const prompt = input.value.trim();
	input.value = "";

	typingBar.classList.add("empty");

	updateTextareaState();

	console.log("[form.submit] Submit event triggered");
	let clientUrl: string | undefined = undefined;
	let hostChoice =
		(hostSelect && hostSelect.value) ||
		localStorage.getItem("host_select") ||
		"local";
	let model = modelSelect.value;
	if (lightningEnabled || hostChoice.startsWith("remote:")) {
		if (await shouldBlockCloudSubmission()) {
			input.value = prompt;
			typingBar.classList.remove("empty");
			updateTextareaState();
			textarea.focus();
			openSignInRequiredModal();
			return;
		}
	}
	if (lightningEnabled) {
		hostChoice = LIGHTNING_CLIENT_URL;
		clientUrl = LIGHTNING_CLIENT_URL;
		model = LIGHTNING_MODEL_VALUE;
	} else {
		if (hostChoice && hostChoice.startsWith("remote:")) {
			clientUrl = hostChoice.slice("remote:".length);
		}
		if (!clientUrl) {
			const models = await window.ollama.listModels();
			if (models.length === 0) {
				const defaultModel = "llama3.2:3b";
				showNotification({
					message: `No models found. Downloading default model: ${defaultModel}`,
					type: "info",
				});
				await pullModel(defaultModel);
				let attempts = 0;
				while (attempts < 10) {
					const models = await window.ollama.listModels();
					if (models.some((m) => m.name === defaultModel)) break;
					await new Promise((r) => setTimeout(r, 1000));
					attempts++;
				}

				await loadOptions();

				modelSelect.value = defaultModel;
				model = defaultModel;
			}
		}
		if (clientUrl) {
			const remoteModels = await window.ollama.listModels(clientUrl);
			if (remoteModels.length === 0) {
				showNotification({
					message: "No models available on the selected remote host.",
					type: "warning",
				});
				return;
			}
		}
	}
	if (isStreaming) {
		window.ollama.stop?.();
		return;
	}

	console.log(
		"[form.submit] Prompt:",
		prompt,
		"CurrentSessionId:",
		currentSessionId,
	);
	if (!prompt || !currentSessionId) return;
	const isCloudChat = isCloudRequest(model, clientUrl);
	if (isCloudChat && !enforceLimit("cloudChatDaily")) {
		input.value = prompt;
		typingBar.classList.remove("empty");
		updateTextareaState();
		textarea.focus();
		return;
	}
	setWelcomeMode(false);
	if (getSessionFlatHistory(sessions[currentSessionId], currentSessionId).length === 0) {
		console.log(
			"[form.submit] First prompt for session, calling autoNameSession...",
		);
		autoNameSession(model, prompt, currentSessionId, clientUrl).catch(
			(err) => {
				console.error("[form.submit] autoNameSession error:", err);
			},
		);
	}
	const session = sessions[currentSessionId];
	activeToolSessionId = currentSessionId;
	session.model = model;

	const supportsVisionForRequest = modelSupportsVisionForRequest(model);
	const droppedImages = supportsVisionForRequest
		? 0
		: attachedFiles.filter((f) => f.type === "image").length;
	const effectiveAttachedFiles = supportsVisionForRequest
		? attachedFiles
		: attachedFiles.filter((f) => f.type !== "image");

	if (droppedImages > 0) {
		showNotification({
			message:
				`Removed ${droppedImages} image attachment${droppedImages === 1 ? "" : "s"} — the selected model does not support vision.`,
			type: "warning",
		});
	}

	const messageContent = buildUserMessageContent(prompt, effectiveAttachedFiles);
	const linkedMediaIds = [
		...new Set(
			effectiveAttachedFiles
				.map((file: any) => file?.mediaId)
				.filter((id: unknown) => typeof id === "string" && !!String(id)),
		),
	];
	const fullPromptText = typeof messageContent === "string"
		? messageContent
		: getMessageText(messageContent);

	attachedFiles = [];
	renderFileIndicator();

	const userEntry = ensureMessageVersioningShape({
		role: "user",
		content: cloneMessageContent(messageContent),
		...(linkedMediaIds.length ? { linkedMediaIds } : {}),
	});

	// Use in-place append during active session to avoid deep-cloning the whole
	// tree. setSessionHistoryRoot below will invalidate the flat cache.
	const root = ensureSessionHistoryRoot(session, currentSessionId || undefined);
	if (!root) {
		setSessionHistoryRoot(session, userEntry, currentSessionId || undefined);
	} else {
		appendToActiveLeafInPlace(root, [userEntry]);
		// Manually invalidate the flat cache since we mutated in place
		sessionFlatHistoryCache.delete(currentSessionId);
	}
	await renderChat();

	const botBubble = document.createElement("div");
	botBubble.className = "chat-bubble bot-bubble thinking";
	botBubble.textContent = "Thinking";
	botBubble.setAttribute("data-text", botBubble.textContent);
	let isThinking = true;
	let isGenerating = false;
	chatBox.appendChild(botBubble);
	chatBox.scrollTop = chatBox.scrollHeight;

	window.ollama.removeAllListeners?.();

	const supportsToolsForRequest = modelSupportsToolsForRequest(model);
	window.ollama.streamPrompt(
		model,
		messageContent,
		{
			search: supportsToolsForRequest && searchEnabled,
			searchEngine: searchEngine,
			imageGen: supportsToolsForRequest && imgEnabled,
			videoGen: supportsToolsForRequest && videoEnabled,
			audioGen: supportsToolsForRequest && audioEnabled,
			presentationGen: supportsToolsForRequest && presentationEnabled,
			customToolIds: supportsToolsForRequest ? enabledCustomToolIds : [],
		},
		clientUrl,
		currentSessionId,
	);
	if (isCloudChat) {
		bumpUsage("cloudChatDaily");
	}

	let fullResponse = "";
	isStreaming = true;
	updateActionButton();

	window.ollama.onResponse(async (chunk) => {
		if (isThinking) {
			botBubble.classList.remove("thinking");
			botBubble.removeAttribute("data-text");
			isThinking = false;
			isGenerating = true;
			botBubble.classList.add("generating");
		}
		fullResponse += chunk;
		const displayText = processTextForDisplay(fullResponse);
		// nosemgrep: javascript.browser.security.insecure-innerhtml
		botBubble.innerHTML =
			await window.utils.markdown_parse_and_purify(displayText);
		if (autoScroll) {
			chatBox.scrollTop = chatBox.scrollHeight;
		}
	});

	window.ollama.onError(async (err) => {
		botBubble.classList.remove("thinking");
		botBubble.removeAttribute("data-text");
		botBubble.classList.remove("generating");
		if (
			err.toString().toLowerCase().includes("token verification failed")
		) {
			botBubble.textContent += `\nInferencePort AI Transport Security has rejected the request. Reason: You are not authorized to use this remote host.`;

			showNotification({
				message:
					"InferencePort AI Transport Security has rejected your request. Reason: You are not authorized to use this remote host.",
				type: "error",
			});
		} else if (err.toString().toLowerCase().includes("connection error")) {
			botBubble.textContent += `\nInferencePort AI could not connect to the host. Please check the host URL and your network connection.`;

			showNotification({
				message:
					"InferencePort AI could not connect to the remote host. Please check the host URL and your network connection.",
				type: "error",
			});
		} else {
			botBubble.textContent += `\n⚠️ Error: ${err}`;

			showNotification({
				message: `Error during streaming: ${err}`,
				type: "error",
			});
		}

		window.ollama.save(sessions);
		window.auth.getSession().then(async (auth) => {
			if (isSyncEnabled() && auth?.session?.isAuthenticated) {
				await safeCallRemote(() =>
					window.sync.saveAllSessions(sessions),
				);
			}
			scheduleRenderSessionList();
		});
		endStreaming();
	});

	window.ollama.onDone(async () => {
		botBubble.classList.remove("thinking");
		botBubble.removeAttribute("data-text");
		botBubble.classList.remove("generating");
		const activeSession = sessions[currentSessionId];
		if (activeSession) {
			const currentRoot = ensureSessionHistoryRoot(activeSession, currentSessionId || undefined);
			const assistantEntry = ensureMessageVersioningShape({
				role: "assistant",
				content: fullResponse,
			});
			if (!currentRoot) {
				setSessionHistoryRoot(activeSession, assistantEntry, currentSessionId || undefined);
			} else {
				// In-place fast append for assistant message during streaming
				appendToActiveLeafInPlace(currentRoot, [assistantEntry]);
				sessionFlatHistoryCache.delete(currentSessionId);
			}
		}
		await renderChat();
		const status = document.createElement("div");
		status.textContent = "✅ Done";
		status.style.marginTop = "8px";
		status.style.fontSize = "14px";
		status.style.color = "#3ca374";
		botBubble.appendChild(status);
		window.ollama.save(sessions);
		window.auth.getSession().then(async (auth) => {
			if (isSyncEnabled() && auth?.session?.isAuthenticated) {
				await safeCallRemote(() =>
					window.sync.saveAllSessions(sessions),
				);
			}
			scheduleRenderSessionList();
		});
		endStreaming();
	});

	window.ollama.onAbort(async () => {
		botBubble.classList.remove("thinking");
		botBubble.removeAttribute("data-text");
		botBubble.classList.remove("generating");
		const activeSession = sessions[currentSessionId];
		if (activeSession) {
			const currentRoot = ensureSessionHistoryRoot(activeSession, currentSessionId || undefined);
			const assistantEntry = ensureMessageVersioningShape({
				role: "assistant",
				content: fullResponse,
			});
			if (!currentRoot) {
				setSessionHistoryRoot(activeSession, assistantEntry, currentSessionId || undefined);
			} else {
				appendToActiveLeafInPlace(currentRoot, [assistantEntry]);
				sessionFlatHistoryCache.delete(currentSessionId);
			}
		}
		await renderChat();
		const status = document.createElement("div");
		status.textContent = "⚠︎ Interrupted";
		status.style.marginTop = "8px";
		status.style.fontSize = "14px";
		status.style.color = "#d9534f";
		botBubble.appendChild(status);
		window.ollama.save(sessions);
		window.auth.getSession().then(async (auth) => {
			if (isSyncEnabled() && auth?.session?.isAuthenticated) {
				await safeCallRemote(() =>
					window.sync.saveAllSessions(sessions),
				);
			}
			scheduleRenderSessionList();
		});
		endStreaming();
	});
});

function renderFileIndicator() {
	fileBar.innerHTML = "";

	if (attachedFiles.length === 0) {
		fileBar.style.display = "none";
		return;
	}

	fileBar.style.display = "flex";

	attachedFiles.forEach((file, index) => {
		const icon = document.createElement("div");
		icon.className = "file-icon";
		if (file.type === "image") {
			const thumb = document.createElement("img");
			thumb.src = `data:${file.mimeType};base64,${file.base64}`;
			thumb.alt = file.name;
			thumb.style.width = "32px";
			thumb.style.height = "32px";
			thumb.style.objectFit = "cover";
			thumb.style.borderRadius = "4px";
			thumb.style.pointerEvents = "none";
			icon.appendChild(thumb);
		} else if (file.previewDataUrl) {
			const thumb = document.createElement("img");
			thumb.src = file.previewDataUrl;
			thumb.alt = file.name;
			thumb.style.width = "32px";
			thumb.style.height = "32px";
			thumb.style.objectFit = "cover";
			thumb.style.borderRadius = "4px";
			thumb.style.pointerEvents = "none";
			icon.appendChild(thumb);
		} else {
			icon.textContent = "📄";
		}
		icon.setAttribute("data-index", String(index));

		icon.addEventListener("click", (e) => {
			if ((e.target as HTMLElement).classList.contains("file-remove"))
				return;
			openFilePreview(file);
		});

		const removeBtn = document.createElement("button");
		removeBtn.className = "file-remove";
		removeBtn.setAttribute("aria-label", "Remove file");
		removeBtn.title = "Remove file";
		removeBtn.innerHTML = "×";
		removeBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			attachedFiles.splice(index, 1);
			renderFileIndicator();
		});

		icon.appendChild(removeBtn);
		fileBar.appendChild(icon);
	});
}

function updateActionButton() {
	if (isStreaming) {
		actionBtn.textContent = "⏹";
		actionBtn.classList.add("streaming");
		actionBtn.setAttribute("aria-label", "Stop streaming");
	} else {
		actionBtn.innerHTML =
			"<img src='../assets/img/up-arrow.svg' alt='send' width='40' height='40' />";
		actionBtn.classList.remove("streaming");
		actionBtn.setAttribute("aria-label", "Send");
	}
}

function endStreaming() {
	isStreaming = false;
	activeToolSessionId = null;
	updateActionButton();
}

try {
	textarea.autocomplete = "off";
} catch (err) {
	void 1;
}

function updateTextareaState() {
	const MAX_LINES = 6;
	const EXTRA_PADDING = 10;

	const styles = window.getComputedStyle(textarea);
	const fontSize = parseFloat(styles.fontSize);
	const lineHeight = parseFloat(styles.lineHeight);
	const paddingTop = parseFloat(styles.paddingTop);
	const paddingBottom = parseFloat(styles.paddingBottom);

	const collapsedHeight = lineHeight + paddingTop + paddingBottom;
	const maxHeight =
		lineHeight * MAX_LINES +
		paddingTop +
		paddingBottom +
		EXTRA_PADDING;

	const value = textarea.value;
	const hasValue = value.length > 0;
	typingBar.classList.toggle("empty", !hasValue);

	textarea.style.height = "auto";
	const scrollHeight = textarea.scrollHeight;

	const targetHeight = Math.max(
		collapsedHeight,
		Math.min(scrollHeight, maxHeight)
	);

	const isExpanded = targetHeight > collapsedHeight + 1;
	const isScrollable = scrollHeight > maxHeight + 1;

	textarea.style.height = `${targetHeight}px`;
	textarea.style.overflowY = isScrollable ? "auto" : "hidden";

	typingBar.classList.toggle("is-expanded", isExpanded);
	typingBar.classList.toggle("is-scrollable", isScrollable);
}


textarea.addEventListener("keydown", (e) => {
	if (e.key === "Enter" && !e.shiftKey) {
		e.preventDefault();
		if (!isStreaming) {
			(document.getElementById("send") as HTMLButtonElement).click();
		}
	}
});

newSessionBtn.addEventListener("click", createNewSession);

(
	document.getElementById("session-search") as HTMLInputElement
).addEventListener("input", renderSessionList);

function openFilePreview(file: AttachedFile) {
	if (file.type === "image") {
		modal.open({
			title: file.name,
			html: `<img
				src="data:${file.mimeType};base64,${file.base64}"
				alt="${escapeHtml(file.name)}"
				style="max-width:100%;max-height:70vh;border-radius:6px;"
			/>`,
			actions: [
				{
					id: "close-file-preview",
					label: "Close",
					onClick: () => modal.close(),
				},
			],
		});
	} else if (file.previewDataUrl) {
		modal.open({
			title: file.name,
			html: `<img
				src="${escapeHtml(file.previewDataUrl)}"
				alt="${escapeHtml(file.name)}"
				style="max-width:100%;max-height:45vh;border-radius:6px;margin-bottom:10px;"
			/>
			<pre class="file-preview">${escapeHtml(file.content)}</pre>`,
			actions: [
				{
					id: "close-file-preview",
					label: "Close",
					onClick: () => modal.close(),
				},
			],
		});
	} else {
		modal.open({
			title: file.name,
			html: `<pre class="file-preview">${escapeHtml(file.content)}</pre>`,
			actions: [
				{
					id: "close-file-preview",
					label: "Close",
					onClick: () => modal.close(),
				},
			],
		});
	}
}

async function setTitle() {
	const titleModel = lightningEnabled
		? LIGHTNING_MODEL_DISPLAY
		: modelSelect.value;
	document.title = titleModel + " - Chat - InferencePortAI";
}

function escapeHtml(value: string): string {
	return escapeSubscriptionHtml(value);
}

function cloneMessageContent(content: any): any {
	if (typeof content === "string") return content;
	try {
		return structuredClone(content);
	} catch {
		return content;
	}
}

function createMessageVersion(content: any): {
	content: any;
	timestamp: number;
	tail: any[];
} {
	return {
		content: cloneMessageContent(content),
		timestamp: Date.now(),
		tail: [],
	};
}

function ensureMessageMetadata(message: any): void {
	if (!message || typeof message !== "object") return;
	if (!message.id) {
		try {
			message.id = crypto.randomUUID();
		} catch {
			message.id = `msg_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
		}
	}
	if (
		typeof message.timestamp !== "number" ||
		!Number.isFinite(message.timestamp) ||
		message.timestamp <= 0
	) {
		message.timestamp = Date.now();
	}

	const supportsVersioning = ["user", "assistant"].includes(String(message.role || ""));
	if (!supportsVersioning && !Array.isArray(message.versions)) return;

	if (!Array.isArray(message.versions) || message.versions.length === 0) {
		message.versions = [createMessageVersion(message.content)];
		message.currentVersionIdx = 0;
	}

	const currentVersionIdx =
		typeof message.currentVersionIdx === "number" &&
		Number.isFinite(message.currentVersionIdx)
			? Math.max(0, Math.min(message.currentVersionIdx, message.versions.length - 1))
			: message.versions.length - 1;
	message.currentVersionIdx = currentVersionIdx;
	const current = message.versions[currentVersionIdx];
	if (!current || typeof current !== "object") {
		message.versions[currentVersionIdx] = createMessageVersion(message.content);
	}
	if (!Array.isArray(message.versions[currentVersionIdx].tail)) {
		message.versions[currentVersionIdx].tail = [];
	}
	if (typeof message.versions[currentVersionIdx].timestamp !== "number") {
		message.versions[currentVersionIdx].timestamp = Date.now();
	}
	if (typeof message.versions[currentVersionIdx].content !== "undefined") {
		message.content = cloneMessageContent(message.versions[currentVersionIdx].content);
	}
}

function appendMessageVersion(message: any, nextContent: any): void {
	ensureMessageMetadata(message);
	if (!Array.isArray(message.versions)) {
		message.versions = [createMessageVersion(message.content)];
	}
	message.versions.push(createMessageVersion(nextContent));
	message.currentVersionIdx = message.versions.length - 1;
	message.timestamp = Date.now();
}

function normalizeSessionsForSync(allSessions: Record<string, any>): void {
	for (const [sessionId, session] of Object.entries(allSessions || {})) {
		if (!session || typeof session !== "object") continue;
		const root = ensureSessionHistoryRoot(session, sessionId);
		if (!root) {
			session.history = [];
			continue;
		}
		const normalizedRoot = cloneAndRepairTree(root);
		const walk = (node: any) => {
			if (!node || typeof node !== "object") return;
			ensureMessageMetadata(node);
			ensureMessageVersioningShape(node);
			const active = getActiveVersionNode(node);
			for (const child of active?.tail || []) walk(child);
		};
		walk(normalizedRoot);
		setSessionHistoryRoot(session, normalizedRoot, sessionId);
	}
}

async function persistSessionsAndSync(): Promise<void> {
	normalizeAllSessionHistories(sessions);
	normalizeSessionsForSync(sessions);
	await window.ollama.save(sessions);
	const auth = await window.auth.getSession();
	if (isSyncEnabled() && auth?.session?.isAuthenticated) {
		const syncResult = await safeCallRemote(
			() => window.sync.saveAllSessions(sessions),
			null,
		);
		const remoteIdMap =
			syncResult && typeof syncResult === "object"
				? (syncResult as any).remoteIdMap
				: null;
		let hasRemoteIdUpdates = false;
		if (remoteIdMap && typeof remoteIdMap === "object") {
			for (const [localId, remoteId] of Object.entries(remoteIdMap)) {
				if (!sessions[localId] || typeof remoteId !== "string" || !remoteId.trim()) {
					continue;
				}
				if (sessions[localId].remoteId === remoteId) continue;
				sessions[localId].remoteId = remoteId;
				hasRemoteIdUpdates = true;
			}
		}
		if (hasRemoteIdUpdates) {
			await window.ollama.save(sessions);
		}
	}
}

function getCurrentSessionMessages(): any[] | null {
	if (!currentSessionId || !sessions[currentSessionId]) {
		return null;
	}

	return getSessionFlatHistory(sessions[currentSessionId], currentSessionId || undefined);
}

function createMessageActionButton(
	label: string,
	title: string,
	onClick: () => void | Promise<void>,
): HTMLButtonElement {
	const button = document.createElement("button");
	button.type = "button";
	button.className = "chat-message-action-btn";
	button.setAttribute("aria-label", title);
	button.title = title;
	button.textContent = label;
	button.addEventListener("click", (event) => {
		event.stopPropagation();
		void onClick();
	});
	return button;
}

async function selectMessageVersion(
	messageIndex: number,
	versionIdx: number,
): Promise<void> {
	const session = currentSessionId ? sessions[currentSessionId] : null;
	if (!session) return;
	const root = ensureSessionHistoryRoot(session, currentSessionId || undefined);
	const history = getSessionFlatHistory(session, currentSessionId || undefined);
	const message = history?.[messageIndex];
	if (!message || !Array.isArray(message.versions) || !message.versions.length) {
		return;
	}
	const clamped = Math.max(0, Math.min(versionIdx, message.versions.length - 1));
	const nextRoot = cloneAndRepairTree(root);
	const updated = findAndUpdateMessage(nextRoot, message.id, (node) => {
		node.currentVersionIdx = clamped;
		const selected = node.versions?.[clamped];
		if (selected && typeof selected.content !== "undefined") {
			node.content = cloneMessageContent(selected.content);
		}
		node.timestamp = Date.now();
	});
	if (!updated) return;
	setSessionHistoryRoot(session, nextRoot, currentSessionId || undefined);
	await persistSessionsAndSync();
	await renderChat();
}

function buildMessageVersionNav(
	msg: any,
	messageIndex: number,
): HTMLDivElement | null {
	if (!Array.isArray(msg?.versions) || msg.versions.length <= 1) return null;

	const total = msg.versions.length;
	const current =
		typeof msg.currentVersionIdx === "number" &&
		Number.isFinite(msg.currentVersionIdx)
			? Math.max(0, Math.min(msg.currentVersionIdx, total - 1))
			: total - 1;

	const nav = document.createElement("div");
	nav.className = "chat-message-version-nav";
    nav.setAttribute("role", "group");
    nav.setAttribute("aria-label", "Message versions");

	const prev = document.createElement("button");
	prev.type = "button";
	prev.className = "chat-message-version-btn";
	prev.innerHTML = "&#8249;";
    prev.setAttribute("aria-label", "Previous message version");
	prev.disabled = current <= 0;
	prev.addEventListener("click", (event) => {
		event.stopPropagation();
		void selectMessageVersion(messageIndex, current - 1);
	});

	const label = document.createElement("span");
	label.className = "chat-message-version-label";
	label.textContent = `${current + 1} / ${total}`;

	const next = document.createElement("button");
	next.type = "button";
	next.className = "chat-message-version-btn";
	next.innerHTML = "&#8250;";
    next.setAttribute("aria-label", "Next message version");
	next.disabled = current >= total - 1;
	next.addEventListener("click", (event) => {
		event.stopPropagation();
		void selectMessageVersion(messageIndex, current + 1);
	});

	nav.appendChild(prev);
	nav.appendChild(label);
	nav.appendChild(next);
	return nav;
}

function openEditMessageDialog(messageIndex: number): void {
	const session = currentSessionId ? sessions[currentSessionId] : null;
	const history = getCurrentSessionMessages();
	const message = history?.[messageIndex];
	if (!message) return;
	normalizeMessageFromActiveVersion(message);

	const sourceText = getMessageText(message.content);
	const initialText = stripAttachedDetailsBlocks(sourceText);
	const initialTextAttachments = extractAttachedTextFiles(sourceText).map((file) => ({
		type: "text",
		name: file.name,
		content: file.content,
	}));
	const initialImageAttachments = getMessageImages(message.content).map((url, index) => {
		const parsed = parseDataUrl(url);
		return {
			type: "image",
			name: `image-${index + 1}.png`,
			mimeType: parsed.mimeType,
			base64: parsed.base64,
		};
	});
	const editAttachments: AttachedFile[] = [
		...initialTextAttachments,
		...initialImageAttachments,
	];

	editModal.open({
		title: "Edit Message",
		html: `
			<textarea
				id="edit-message-input"
				class="modal-input"
				rows="8"
				style="width:100%; resize:vertical;"
			>${escapeHtml(initialText)}</textarea>
			<div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
				${
					isMediaLibraryAvailable()
						? `<button id="edit-attach-media" class="btn-ghost" type="button">Add from media library</button>`
						: ""
				}
				<button id="edit-clear-media" class="btn-ghost" type="button">Clear attachments</button>
			</div>
			<div id="edit-attachment-count" style="margin-top:8px;font-size:12px;opacity:0.8;"></div>
		`,
		actions: [
			{
				id: "cancel-edit-message",
				label: "Cancel",
				onClick: () => editModal.close(),
			},
			{
				id: "save-edit-message",
				label: "Save",
				onClick: async () => {
					const input = document.getElementById(
						"edit-message-input",
					) as HTMLTextAreaElement;
					if (!input) return;

					const updated = input.value;
					if (!updated.trim()) {
						showNotification({
							message: "Message cannot be empty.",
							type: "warning",
						});
						return;
					}

					const latestHistory = getCurrentSessionMessages();
					if (!latestHistory?.[messageIndex]) {
						editModal.close();
						return;
					}

					const existing = latestHistory[messageIndex];
					const nextContent = buildUserMessageContent(updated, editAttachments);
					const linkedMediaIds = [
						...new Set(
							editAttachments
								.map((file: any) => file?.mediaId)
								.filter((id: unknown) => typeof id === "string" && !!String(id)),
						),
					];
					const root = ensureSessionHistoryRoot(session, currentSessionId || undefined);
					const nextRoot = cloneAndRepairTree(root);
					const context = findMessageContext(nextRoot, existing.id);
					if (!context?.message) return;
					findAndUpdateMessage(nextRoot, existing.id, (messageNode) => {
						if (
							messageNode.role === "user" &&
							Array.isArray(context.parentTail) &&
							context.index >= 0
						) {
							const trailing = context.parentTail.splice(context.index + 1);
							if (trailing.length) {
								const currentVersion = getActiveVersionNode(messageNode);
								currentVersion.tail = [...(currentVersion.tail || []), ...trailing];
							}
						}
						messageNode.versions.push({
							content: cloneMessageContent(nextContent),
							tail: [],
							timestamp: Date.now(),
						});
						messageNode.currentVersionIdx = messageNode.versions.length - 1;
						messageNode.content = cloneMessageContent(nextContent);
						if (linkedMediaIds.length) messageNode.linkedMediaIds = linkedMediaIds;
						else delete messageNode.linkedMediaIds;
						messageNode.timestamp = Date.now();
					});
					setSessionHistoryRoot(session, nextRoot, currentSessionId || undefined);
					// Invalidate markdown cache for this session since content changed
					markdownCache.delete(currentSessionId);

					await persistSessionsAndSync();
					await renderChat();
					editModal.close();
				},
			},
		],
	});
	setTimeout(() => {
		const attachBtn = document.getElementById("edit-attach-media");
		const clearBtn = document.getElementById("edit-clear-media");
		const countEl = document.getElementById("edit-attachment-count");
		const renderCount = () => {
			if (!countEl) return;
			countEl.textContent = `${editAttachments.length} attachment${editAttachments.length === 1 ? "" : "s"} selected`;
		};
		renderCount();
		attachBtn?.addEventListener("click", () => {
			void openMediaPicker({
				title: "Attach media to edited message",
				onSelect: async (items) => {
					for (const item of items) {
						const attachment = await mediaItemToAttachment(item);
						if (attachment) editAttachments.push(attachment as AttachedFile);
					}
					renderCount();
				},
			});
		});
		clearBtn?.addEventListener("click", () => {
			editAttachments.splice(0, editAttachments.length);
			renderCount();
		});
	}, 0);
}

function openDeleteMessageDialog(messageIndex: number): void {
	editModal.open({
		title: "Delete Message",
		html: `<p>This message will be permanently deleted.</p>`,
		actions: [
			{
				id: "cancel-delete-message",
				label: "Cancel",
				onClick: () => editModal.close(),
			},
			{
				id: "confirm-delete-message",
				label: "Delete",
				onClick: async () => {
					const session = currentSessionId ? sessions[currentSessionId] : null;
					if (!session) {
						editModal.close();
						return;
					}
					const history = getSessionFlatHistory(
						session,
						currentSessionId || undefined,
					);
					const target = history?.[messageIndex];
					if (!target?.id) {
						editModal.close();
						return;
					}
					const root = ensureSessionHistoryRoot(session, currentSessionId || undefined);
					if (!root) {
						editModal.close();
						return;
					}
					const nextRoot = cloneAndRepairTree(root);
					const context = findMessageContext(nextRoot, target.id);
					if (!context) {
						editModal.close();
						return;
					}
					if (context.parentTail && context.index >= 0) {
						context.parentTail.splice(context.index, 1);
					} else if (context.message?.id === nextRoot.id) {
						setSessionHistoryRoot(session, null, currentSessionId || undefined);
						markdownCache.delete(currentSessionId);
						await persistSessionsAndSync();
						await renderChat();
						editModal.close();
						return;
					}
					setSessionHistoryRoot(session, nextRoot, currentSessionId || undefined);
					markdownCache.delete(currentSessionId);
					await persistSessionsAndSync();
					await renderChat();
					editModal.close();
				},
			},
		],
	});
}

function buildMessageActions(
	msg: any,
	messageIndex: number,
): HTMLDivElement | null {
	if (!["user", "assistant"].includes(msg?.role)) {
		return null;
	}

	const actions = document.createElement("div");
	actions.className = "chat-message-actions";

	const contentText = getMessageText(msg.content);
	const canEdit = contentText.length > 0;
	if (canEdit) {
		actions.appendChild(
			createMessageActionButton("Edit", "Edit message", () =>
				openEditMessageDialog(messageIndex),
			),
		);
	}

	actions.appendChild(
		createMessageActionButton("Delete", "Delete message", () =>
			openDeleteMessageDialog(messageIndex),
		),
	);

	actions.appendChild(
		createMessageActionButton("Copy", "Copy message", async () => {
			const content = getMessageText(msg.content);
			try {
				await navigator.clipboard.writeText(content);
				showNotification({
					message: "Message copied.",
					type: "success",
				});
			} catch (err) {
				showNotification({
					message: "Failed to copy message.",
					type: "error",
				});
			}
		}),
	);

	return actions;
}

/**
 * Keep message actions outside the content bubble. Short user messages need
 * room for controls without forcing the bubble to become 200px wide, and long
 * replies must never have action buttons floating over their last paragraph.
 */
function appendMessageWithControls(
    chatContainer: HTMLElement,
    bubble: HTMLDivElement,
    message: any,
    messageIndex: number,
): void {
    const group = document.createElement("div");
    group.className =
        message.role === "user"
            ? "chat-message-group chat-message-group--user"
            : "chat-message-group chat-message-group--assistant";
    group.appendChild(bubble);

    const actions = buildMessageActions(message, messageIndex);
    const versionNav = buildMessageVersionNav(message, messageIndex);
    if (actions || versionNav) {
        const controls = document.createElement("div");
        controls.className = "chat-message-controls";
        if (actions) controls.appendChild(actions);
        if (versionNav) controls.appendChild(versionNav);
        group.appendChild(controls);
    }

    chatContainer.appendChild(group);
}

function isSafeHttpImageUrl(url: string): boolean {
	return /^https?:\/\//i.test(url);
}

function isDataImageUrl(url: string): boolean {
	return /^data:image\//i.test(url);
}

async function sanitizeSvgDataUrl(url: string): Promise<string | null> {
	const match = url.match(/^data:image\/svg\+xml(;base64)?,(.*)$/i);
	if (!match) return null;

	const isBase64 = !!match[1];
	const payload = match[2] || "";

	let svg: string;
	try {
		if (isBase64) {
			const decoded = atob(payload);
			svg = decoded;
		} else {
			svg = decodeURIComponent(payload);
		}
	} catch {
		return null;
	}

	const sanitizedSvg = await window.utils.sanitizeSVG(svg);

	let encoded: string;
	if (isBase64) {
		encoded = btoa(sanitizedSvg);
		return `data:image/svg+xml;base64,${encoded}`;
	} else {
		encoded = encodeURIComponent(sanitizedSvg);
		return `data:image/svg+xml,${encoded}`;
	}
}

async function makeSafeImageUrl(url: string): Promise<string | null> {
	if (/^https?:\/\//i.test(url)) {
		return url;
	}

	if (!/^data:image\//i.test(url)) {
		return null;
	}

	if (/^data:image\/svg\+xml/i.test(url)) {
		return sanitizeSvgDataUrl(url);
	}

	return url;
}

// ─── Markdown cache ────────────────────────────────────────────────────────────
// Keyed by sessionId -> Map<messageId, { contentKey: string; html: string }>.
// Using a two-level Map keeps eviction cheap: delete the whole session map
// when the session is edited, deleted, or switched.
//
// Memory bound: we only cache the CURRENT session. Switching sessions drops
// the previous session's cache so long conversations don't accumulate unboundedly.
// Each entry is a short string key + rendered HTML string — typical sizes are
// a few KB per message, well within budget even for 200-message sessions.
const markdownCache = new Map<string, Map<string, { key: string; html: string }>>();

function getMarkdownCacheEntry(
	sessionId: string,
	messageId: string,
	contentKey: string,
): string | null {
	const sessionMap = markdownCache.get(sessionId);
	if (!sessionMap) return null;
	const entry = sessionMap.get(messageId);
	if (!entry || entry.key !== contentKey) return null;
	return entry.html;
}

function setMarkdownCacheEntry(
	sessionId: string,
	messageId: string,
	contentKey: string,
	html: string,
): void {
	let sessionMap = markdownCache.get(sessionId);
	if (!sessionMap) {
		sessionMap = new Map();
		markdownCache.set(sessionId, sessionMap);
	}
	sessionMap.set(messageId, { key: contentKey, html });
}

// Evict all sessions except the current one to keep memory usage constant
// regardless of how many sessions exist.
function evictStaleMarkdownCaches(keepSessionId: string | null): void {
	for (const key of markdownCache.keys()) {
		if (key !== keepSessionId) markdownCache.delete(key);
	}
}

async function getCachedMarkdown(
	sessionId: string,
	messageId: string,
	content: string,
): Promise<string> {
	// Use the full content string as the cache key to guarantee correctness.
	// Modern JS engines handle string equality checks efficiently, and this
	// avoids false cache hits when edits occur beyond the first 128 characters.
	const contentKey = content;
	const cached = getMarkdownCacheEntry(sessionId, messageId, contentKey);
	if (cached !== null) return cached;

	const html = await window.utils.markdown_parse_and_purify(content);
	setMarkdownCacheEntry(sessionId, messageId, contentKey, html);
	return html;
}

async function renderChat() {
	// Evict stale session markdown caches before rendering to avoid unbounded
	// memory growth when the user has many sessions with long histories.
	evictStaleMarkdownCaches(currentSessionId);

	// Selective asset URL eviction: only revoke URLs for assets no longer
	// present in the current history, rather than clearing the entire cache.
	const chatBoxEl = document.getElementById("chat-box");
	if (!chatBoxEl) {
		console.warn("renderChat aborted: chatBox not found");
		return;
	}

	if (!currentSessionId) {
		currentSessionId = Object.keys(sessions)[0] || null;
	}

	const session = sessions[currentSessionId];
    const threadTitle = document.getElementById("chat-current-title");
    if (threadTitle) {
        threadTitle.textContent =
            typeof session?.name === "string" && session.name.trim()
                ? session.name
                : "Conversation";
    }
	const flatHistory = session
		? getSessionFlatHistory(session, currentSessionId || undefined)
		: [];

	// Compute the set of asset IDs still in the history before clearing the DOM
	const liveAssetIds = new Set<string>();
	for (const msg of flatHistory) {
		if (msg.role === "image" || msg.role === "video" || msg.role === "audio" || msg.role === "file") {
			const ref = resolveMediaContentRef(msg.content);
			if (ref.assetId) liveAssetIds.add(ref.assetId);
		}
	}

	// Revoke only orphaned object URLs
	for (const [cacheKey, url] of assetObjectUrlCache) {
		const assetId = getAssetIdFromObjectUrlCacheKey(cacheKey);
		if (!assetId) continue;
		if (!liveAssetIds.has(assetId)) {
			try { URL.revokeObjectURL(url); } catch {}
			assetObjectUrlCache.delete(cacheKey);
		}
	}

	chatBoxEl.innerHTML = "";
	liveToolBubbles.clear();

	if (!session || flatHistory.length === 0) {
		setWelcomeMode(true);
		return;
	}

	setWelcomeMode(false);

	for (const [messageIndex, msg] of flatHistory.entries()) {
		normalizeMessageFromActiveVersion(msg);
		if (msg.role === "user") {
			const bubble = document.createElement("div");
			bubble.className = "chat-bubble user-bubble has-message-actions";

			const textContent = getMessageText(msg.content);
			const fileAttachments = extractAttachedTextFiles(textContent);
			const displayText = stripAttachedDetailsBlocks(textContent);

			// Use cached markdown to avoid re-parsing unchanged messages
			const renderedHtml = await getCachedMarkdown(
				currentSessionId,
				msg.id || String(messageIndex),
				displayText || "",
			);
			// nosemgrep: javascript.browser.security.insecure-innerhtml
			bubble.innerHTML = renderedHtml;

			const imageUrls = getMessageImages(msg.content);
			for (const url of imageUrls) {
				const imgWrapper = document.createElement("div");
				imgWrapper.className = "user-attached-image-wrapper";

				const img = document.createElement("img");
				img.src = url;
				img.alt = "Attached image";
				img.className = "user-attached-image";
				img.style.maxWidth = "100%";
				img.style.maxHeight = "320px";
				img.style.borderRadius = "8px";
				img.style.marginTop = "8px";
				img.style.display = "block";
				img.style.cursor = "pointer";
				img.addEventListener("click", async () => {
					const safeUrl = await makeSafeImageUrl(url);
					if (!safeUrl) {
						return;
					}

					const escaped = safeUrl
						.replace(/"/g, "&quot;")
						.replace(/'/g, "&#39;");

					modal.open({
						title: "Attached image",
						html: `<img src="${escaped}" alt="Attached image" style="max-width:100%;max-height:75vh;border-radius:6px;" />`,
						actions: [
							{
								id: "close-img-modal",
								label: "Close",
								onClick: () => modal.close(),
							},
						],
					});
				});
				imgWrapper.appendChild(img);
				bubble.appendChild(imgWrapper);
			}

			if (fileAttachments.length > 0) {
				const row = document.createElement("div");
				row.className = "msg-file-attachments";
				for (const file of fileAttachments) {
					const chip = document.createElement("button");
					chip.type = "button";
					chip.className = "file-attachment-chip";
					chip.textContent = file.name;
					chip.addEventListener("click", () => {
						openFilePreview({
							type: "text",
							name: file.name,
							content: file.content,
						});
					});
					row.appendChild(chip);
				}
				bubble.appendChild(row);
			}

			appendMessageWithControls(chatBoxEl, bubble, msg, messageIndex);
			continue;
		}

		/* ---------------- ASSISTANT ---------------- */
		if (msg.role === "assistant") {
			// Use cached markdown for assistant messages too
			const rawHtml = await getCachedMarkdown(
				currentSessionId,
				msg.id || String(messageIndex),
				msg.content || "",
			);
			const html = rawHtml.replace(/&lt;session_name&gt;[\s\S]*?&lt;\/session_name&gt;/gi, "");
			const temp = document.createElement("div");
			temp.innerHTML = html;

			const botContainer = document.createElement("div");
			botContainer.className =
				"chat-bubble bot-bubble has-message-actions";

			Array.from(temp.childNodes).forEach((node) => {
				const el = node as HTMLElement;
				if (
					el.nodeType === Node.ELEMENT_NODE &&
					el.tagName.toLowerCase() === "pre"
				) {
					const preEl = el as HTMLPreElement;
					const codeEl = preEl.querySelector("code");
					if (!codeEl) {
						botContainer.appendChild(node.cloneNode(true));
						return;
					}
					let lang = "code";

					if (codeEl.className) {
						const match =
							codeEl.className.match(/language-([\w-]+)/);
						if (match) lang = match[1];
					}

					if (lang === "svg") {
						const svgCode = codeEl?.textContent || "";
						const img = document.createElement("img") as HTMLImageElement;
						img.src = "data:image/svg+xml," + encodeURIComponent(svgCode);
						img.style.maxWidth = "100%";
						img.style.cursor = "pointer";
						img.onclick = () => {
							const panel = document.getElementById("svg-side-panel") as HTMLDivElement;
							if (panel) {
								panel.innerHTML = "";
								const header = document.createElement("div") as HTMLDivElement;
								header.style.position = "relative";
								header.style.height = "40px";
								const closeBtn = document.createElement("span") as HTMLSpanElement;
								closeBtn.textContent = "✕";
								closeBtn.style.position = "absolute";
								closeBtn.style.top = "10px";
								closeBtn.style.right = "10px";
								closeBtn.style.cursor = "pointer";
								closeBtn.style.fontSize = "20px";
								closeBtn.onclick = () => (panel.style.display = "none");
								header.appendChild(closeBtn);
								const toggle = document.createElement("div") as HTMLDivElement;
								toggle.style.position = "absolute";
								toggle.style.top = "10px";
								toggle.style.left = "10px";
								toggle.style.width = "30px";
								toggle.style.height = "30px";
								toggle.style.borderRadius = "5px";
								toggle.style.color = "#000000";
								toggle.style.background = "#f0f0f0";
								toggle.style.display = "flex";
								toggle.style.alignItems = "center";
								toggle.style.justifyContent = "center";
								toggle.style.cursor = "pointer";
								toggle.textContent = "👁️";
								let showImage = true;
								const imgDiv = document.createElement("div") as HTMLDivElement;
								const imgCopy = document.createElement("img") as HTMLImageElement;
								imgCopy.src = img.src;
								imgCopy.style.width = "100%";
								imgDiv.appendChild(imgCopy);
								const xmlDiv = document.createElement("div") as HTMLDivElement;
								const xmlLabel = document.createElement("h3") as HTMLHeadingElement;
								xmlLabel.textContent = "SVG XML";
								xmlDiv.appendChild(xmlLabel);
								const xmlPre = document.createElement("pre") as HTMLPreElement;
								xmlPre.textContent = svgCode;
								xmlPre.style.whiteSpace = "pre-wrap";
								xmlDiv.appendChild(xmlPre);
								const content = document.createElement("div") as HTMLDivElement;
								content.appendChild(imgDiv);
								toggle.onclick = () => {
									showImage = !showImage;
									toggle.textContent = showImage ? "👁️" : "</>";
									content.innerHTML = "";
									content.appendChild(showImage ? imgDiv : xmlDiv);
								};
								header.appendChild(toggle);
								panel.appendChild(header);
								panel.appendChild(content);
								panel.style.display = "block";
							}
						};
						botContainer.appendChild(img);
					} else {
						const codeBubble = document.createElement(
							"div",
						) as HTMLDivElement;
						codeBubble.className = "ai-code-bubble";

						const header = document.createElement(
							"div",
						) as HTMLDivElement;
						header.className = "ai-code-header";

						const langLabel = document.createElement(
							"span",
						) as HTMLSpanElement;
						langLabel.className = "ai-code-lang";
						langLabel.textContent = lang;

						const copyBtn = document.createElement(
							"button",
						) as HTMLButtonElement;
						copyBtn.className = "ai-copy-btn";
						copyBtn.textContent = "Copy";
						copyBtn.onclick = () => {
							navigator.clipboard.writeText(
								codeEl?.textContent || "",
							);
							copyBtn.textContent = "Copied!";
							setTimeout(() => (copyBtn.textContent = "Copy"), 1200);
						};

						header.appendChild(langLabel);
						header.appendChild(copyBtn);
						codeBubble.appendChild(header);
						codeBubble.appendChild(preEl.cloneNode(true));
						botContainer.appendChild(codeBubble);
					}
				} else {
					botContainer.appendChild(node.cloneNode(true));
				}
			});

			appendMessageWithControls(chatBoxEl, botContainer, msg, messageIndex);
			continue;
		}

		if (msg.role === "file") {
			renderPresentationAsset(msg.content, chatBoxEl, typeof msg.name === "string" ? msg.name : undefined);
			continue;
		}

		if (msg.role === "image") {
			renderImageAssetFromContent(
				msg.content,
				chatBoxEl,
				typeof msg.mimeType === "string" && msg.mimeType.trim()
					? msg.mimeType
					: "image/png",
			);
			continue;
		}

		if (msg.role === "video") {
			renderMediaAssetFromContent(
				"video",
				msg.content,
				chatBoxEl,
				typeof msg.mimeType === "string" && msg.mimeType.trim()
					? msg.mimeType
					: "video/mp4",
			);
			continue;
		}

		if (msg.role === "audio") {
			renderMediaAssetFromContent(
				"audio",
				msg.content,
				chatBoxEl,
				typeof msg.mimeType === "string" && msg.mimeType.trim()
					? msg.mimeType
					: "audio/mpeg",
			);
			continue;
		}

		if (msg.role === "tool") {
			const toolBubble = document.createElement("div");
			toolBubble.className = "chat-bubble tool-bubble";

			const header = document.createElement("div");
			header.className = "tool-header";
			const payload = safeParseJSON(msg.content);
			const status =
				payload && typeof payload === "object"
					? payload.status
					: "resolved";
			if (msg.name === "generate_image") {
				if (status === "awaiting_input") {
					header.textContent = "Image generation requested";
				} else if (status === "pending") {
					header.textContent = "Image generation in progress";
				} else if (status === "canceled") {
					header.textContent = "Image generation canceled";
				} else {
					header.textContent = "Generated image";
				}
			} else if (msg.name === "generate_video") {
				if (status === "awaiting_input") {
					header.textContent = "Video generation requested";
				} else if (status === "pending") {
					header.textContent = "Video generation in progress";
				} else if (status === "canceled") {
					header.textContent = "Video generation canceled";
				} else {
					header.textContent = "Generated video";
				}
			} else if (msg.name === "generate_audio") {
				if (status === "awaiting_input") {
					header.textContent = "Music/SFX generation requested";
				} else if (status === "pending") {
					header.textContent = "Music/SFX generation in progress";
				} else if (status === "canceled") {
					header.textContent = "Music/SFX generation canceled";
				} else {
					header.textContent = "Generated Music/SFX";
				}
			} else {
				header.textContent = `🔧 Tool: ${msg.name ?? "unknown"}`;
			}

			toolBubble.appendChild(header);

			if (msg.name === "generate_image") {
				const options = getImageOptionsFromToolMessage(msg);
				if (options) {
					const summary = createToolSummaryElement([
						["Prompt", options.prompt || "(none)"],
						["Mode", options.mode || IMAGE_MODE_OPTIONS[0]],
					]);

					if (options.image_urls?.length) {
						options.image_urls.forEach((item, i) => {
							summary.appendChild(
								createToolSummaryRow(
									`Image ${i + 1}`,
									createCopyableToolValueElement(item, 100),
								),
							);
						});
					} else {
						summary.appendChild(createToolSummaryRow("Images", "None"));
					}

					toolBubble.appendChild(summary);
				}
			}

			if (msg.name === "generate_video") {
				const options = getVideoOptionsFromToolMessage(msg);
				if (options) {
					const summary = createToolSummaryElement([
						["Prompt", options.prompt || "(none)"],
						["Ratio", options.ratio || VIDEO_RATIO_OPTIONS[0]],
						["Mode", options.mode || VIDEO_MODE_OPTIONS[0]],
						[
							"Duration",
							`${options.duration ?? DEFAULT_VIDEO_DURATION}s`,
						],
					]);

					if (options.image_urls?.length) {
						options.image_urls.forEach((item, i) => {
							summary.appendChild(
								createToolSummaryRow(
									`Image ${i + 1}`,
									createCopyableToolValueElement(item, 100),
								),
							);
						});
					} else {
						summary.appendChild(createToolSummaryRow("Images", "None"));
					}

					toolBubble.appendChild(summary);
				}
			}

			if (msg.name === "generate_audio") {
				const options = getAudioOptionsFromToolMessage(msg);
				if (options) {
					toolBubble.appendChild(
						createToolSummaryElement([
							["Prompt", options.prompt || "(none)"],
						]),
					);
				}
			}

			chatBoxEl.appendChild(toolBubble);
			continue;
		}

		console.warn("Unknown message role:", msg.role, msg);
	}

	renderMathInElement(document.body, {
		delimiters: [
			{ left: "$$", right: "$$", display: true },
			{ left: "$", right: "$", display: false },
			{ left: "\\(", right: "\\)", display: false },
			{ left: "\\[", right: "\\]", display: true },
		],
		throwOnError: false,
	});

	document.querySelectorAll("pre code").forEach(() => void 0);

	if (autoScroll) {
		chatBoxEl.scrollTop = chatBoxEl.scrollHeight;
	}
}

function createImageAssetBubble(dataUrl: string): HTMLDivElement {
	const botContainer = document.createElement("div");
	botContainer.className = "chat-bubble image-bubble";

	const imageWrapper = document.createElement("div");
	imageWrapper.className = "image-wrapper";

	const img = document.createElement("img");
	img.src = dataUrl;
	img.alt = "Generated image";

	const downloadBtn = document.createElement("button");
	downloadBtn.className = "image-download-btn";
	downloadBtn.textContent = "Download";
	downloadBtn.onclick = () => {
		const a = document.createElement("a");
		a.href = dataUrl;
		a.download = `image-${Date.now()}.png`;
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
	};

	imageWrapper.appendChild(img);
	imageWrapper.appendChild(downloadBtn);
	botContainer.appendChild(imageWrapper);
	return botContainer;
}

function createVideoAssetBubble(dataUrl: string): HTMLDivElement {
	const botContainer = document.createElement("div");
	botContainer.className = "chat-bubble image-bubble";

	const video = document.createElement("video");
	video.controls = true;
	video.src = dataUrl;
	video.preload = "metadata";
	video.style.width = "100%";
	video.style.borderRadius = "8px";

	const downloadBtn = document.createElement("button");
	downloadBtn.className = "image-download-btn";
	downloadBtn.textContent = "Download";
	downloadBtn.onclick = () => {
		const a = document.createElement("a");
		a.href = dataUrl;
		a.download = `video-${Date.now()}.mp4`;
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
	};

	botContainer.appendChild(video);
	botContainer.appendChild(downloadBtn);
	return botContainer;
}

function createAudioAssetBubble(dataUrl: string): HTMLDivElement {
	const botContainer = document.createElement("div");
	botContainer.className = "chat-bubble image-bubble";

	const audio = document.createElement("audio");
	audio.controls = true;
	audio.src = dataUrl;
	audio.preload = "metadata";
	audio.style.width = "100%";

	const downloadBtn = document.createElement("button");
	downloadBtn.className = "image-download-btn";
	downloadBtn.textContent = "Download";
	downloadBtn.onclick = () => {
		const a = document.createElement("a");
		a.href = dataUrl;
		a.download = `audio-${Date.now()}.mp3`;
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
	};

	botContainer.appendChild(audio);
	botContainer.appendChild(downloadBtn);
	return botContainer;
}

function isInlineMediaUrl(content: string): boolean {
	return (
		content.startsWith("data:") ||
		content.startsWith("blob:") ||
		content.startsWith("http://") ||
		content.startsWith("https://")
	);
}

function resolveMediaContentRef(content: unknown): {
	inlineUrl: string | null;
	assetId: string | null;
	mimeType?: string;
	name?: string;
} {
	if (typeof content === "string") {
		const value = content.trim();
		if (!value) return { inlineUrl: null, assetId: null };
		if (isInlineMediaUrl(value)) return { inlineUrl: value, assetId: null };
		return { inlineUrl: null, assetId: value };
	}
	if (content && typeof content === "object") {
		const record = content as Record<string, unknown>;
		const src = typeof record.src === "string" ? record.src.trim() : "";
		if (src && isInlineMediaUrl(src)) {
			return {
				inlineUrl: src,
				assetId: null,
				mimeType: typeof record.mimeType === "string" ? record.mimeType : undefined,
				name: typeof record.name === "string" ? record.name : undefined,
			};
		}
		const assetId =
			typeof record.assetId === "string"
				? record.assetId.trim()
				: typeof record.id === "string"
					? record.id.trim()
					: "";
		return {
			inlineUrl: null,
			assetId: assetId || null,
			mimeType: typeof record.mimeType === "string" ? record.mimeType : undefined,
			name: typeof record.name === "string" ? record.name : undefined,
		};
	}
	return { inlineUrl: null, assetId: null };
}

function createCrossClientMediaNoticeBubble(
	role: "image" | "video" | "audio",
): HTMLDivElement {
	const bubble = document.createElement("div");
	bubble.className = "chat-bubble tool-bubble";
	if (role === "video") {
		bubble.innerHTML =
			"Video generation is not synced between desktop and web yet. View this video in the original app or website where it was generated.";
	} else if (role === "audio") {
		bubble.innerHTML =
			"Audio generation is not synced between desktop and web yet. View this audio in the original app or website where it was generated.";
	} else {
		bubble.innerHTML =
			"This image could not be loaded here. It may have been generated while signed out or saved only in another client. Open it where it was originally generated.";
	}
	return bubble;
}

async function getAssetObjectUrl(
	assetId: string,
	mimeType: string,
): Promise<string> {
	const cacheKey = `${mimeType}:${assetId}`;
	if (assetObjectUrlCache.has(cacheKey)) {
		return assetObjectUrlCache.get(cacheKey)!;
	}

	const rawBuffer = await window.utils.getAsset(assetId);

	const uint8 =
		rawBuffer instanceof Uint8Array ? rawBuffer : new Uint8Array(rawBuffer);

	const typedBlob = new Blob([uint8], { type: mimeType });

	const objectUrl = URL.createObjectURL(typedBlob);
	assetObjectUrlCache.set(cacheKey, objectUrl);
	return objectUrl;
}

function renderImageAssetFromContent(
	content: unknown,
	chatBox: HTMLDivElement,
	mimeType = "image/png",
): void {
	const ref = resolveMediaContentRef(content);
	if (ref.inlineUrl) {
		chatBox.appendChild(createImageAssetBubble(ref.inlineUrl));
		return;
	}
	if (!ref.assetId) {
		chatBox.appendChild(createCrossClientMediaNoticeBubble("image"));
		return;
	}

	const loadingBubble = document.createElement("div");
	loadingBubble.className = "chat-bubble tool-bubble";
	loadingBubble.textContent = "Loading image asset...";
	chatBox.appendChild(loadingBubble);

	void getAssetObjectUrl(ref.assetId, ref.mimeType || mimeType)
		.then((objectUrl) => {
			const imageBubble = createImageAssetBubble(objectUrl);
			loadingBubble.replaceWith(imageBubble);
			if (autoScroll) chatBox.scrollTop = chatBox.scrollHeight;
		})
		.catch((err) => {
			loadingBubble.replaceWith(createCrossClientMediaNoticeBubble("image"));
		});
}

function renderMediaAssetFromContent(
	role: "video" | "audio",
	content: unknown,
	chatBox: HTMLDivElement,
	mimeType?: string,
): void {
	const ref = resolveMediaContentRef(content);
	if (ref.inlineUrl) {
		chatBox.appendChild(
			role === "video"
				? createVideoAssetBubble(ref.inlineUrl)
				: createAudioAssetBubble(ref.inlineUrl),
		);
		return;
	}
	if (!ref.assetId) {
		chatBox.appendChild(createCrossClientMediaNoticeBubble(role));
		return;
	}

	const loadingBubble = document.createElement("div");
	loadingBubble.className = "chat-bubble tool-bubble";
	loadingBubble.textContent = `Loading ${role} asset...`;
	chatBox.appendChild(loadingBubble);

	const fallbackMimeType = role === "video" ? "video/mp4" : "audio/mpeg";
	void getAssetObjectUrl(ref.assetId, ref.mimeType || mimeType || fallbackMimeType)
		.then((objectUrl) => {
			const mediaBubble =
				role === "video"
					? createVideoAssetBubble(objectUrl)
					: createAudioAssetBubble(objectUrl);
			loadingBubble.replaceWith(mediaBubble);
			if (autoScroll) chatBox.scrollTop = chatBox.scrollHeight;
		})
		.catch((err) => {
			loadingBubble.replaceWith(createCrossClientMediaNoticeBubble(role));
		});
}

function renderPresentationAsset(content: unknown, chatBox: HTMLDivElement, name?: string): void {
	const mime = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
	const ref = resolveMediaContentRef(content);
	const bubble = document.createElement("div");
	bubble.className = "chat-bubble tool-bubble";
	const title = document.createElement("div");
	title.textContent = name || ref.name || "PowerPoint presentation.pptx";
	const button = document.createElement("button");
	button.className = "image-download-btn";
	button.textContent = "Download PowerPoint";
	button.disabled = true;
	bubble.append(title, button);
	chatBox.appendChild(bubble);
	if (!ref.assetId) { button.textContent = "Presentation unavailable"; return; }
	void getAssetObjectUrl(ref.assetId, mime).then(url => {
		button.disabled = false;
		button.onclick = () => {
			const link = document.createElement("a");
			link.href = url;
			link.download = title.textContent || "presentation.pptx";
			link.click();
		};
	}).catch(() => { button.textContent = "Presentation unavailable"; });
}

function renderAsset(
	role: "image" | "video" | "audio" | "file",
	content: string,
	mimeType?: string,
	name?: string,
) {
	const chatBox = document.getElementById("chat-box");
	if (!chatBox) return;

	if (role === "file") {
		renderPresentationAsset(content, chatBox, name);
	} else if (role === "image") {
		renderImageAssetFromContent(content, chatBox, mimeType || "image/png");
	} else {
		renderMediaAssetFromContent(role, content, chatBox, mimeType);
	}

	if (autoScroll) {
		chatBox.scrollTop = chatBox.scrollHeight;
	}
}

function safeParseJSON(value: unknown): any | null {
	if (typeof value !== "string") return null;
	try {
		return JSON.parse(value);
	} catch {
		return null;
	}
}

function fileToDataUri(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result || ""));
		reader.onerror = () =>
			reject(reader.error || new Error("Failed to read image file"));
		reader.readAsDataURL(file);
	});
}

function attachAutoImageUpload(
	fieldWrapper: HTMLLabelElement,
	targetInput: HTMLInputElement,
): void {
	const hiddenFileInput = document.createElement("input");
	hiddenFileInput.type = "file";
	hiddenFileInput.accept = "image/*";
	hiddenFileInput.className = "tool-hidden-file-input";

	const hint = document.createElement("div");
	hint.className = "video-tool-upload-hint";
	const renderDefaultHint = () => {
		hint.textContent = "Paste URL/data URI or ";
		const link = document.createElement("a");
		link.href = "#";
		link.className = "video-tool-upload-link";
		link.textContent = "click here to upload";
		link.addEventListener("click", (event) => {
			event.preventDefault();
			if (targetInput.disabled || hiddenFileInput.disabled) return;
			hiddenFileInput.click();
		});
		hint.appendChild(link);
	};
	renderDefaultHint();

	const setFromFile = async (file: File): Promise<void> => {
		if (!file.type.startsWith("image/")) {
			hint.textContent = "Only image files are supported.";
			return;
		}

		hint.textContent = "Converting image...";
		try {
			targetInput.value = await fileToDataUri(file);
			hint.textContent = `Uploaded: ${file.name}`;
		} catch (err: any) {
			hint.textContent = `Upload failed: ${String(err)}`;
		}
	};

	fieldWrapper.appendChild(hiddenFileInput);
	fieldWrapper.appendChild(hint);

	hiddenFileInput.addEventListener("change", async () => {
		const file = hiddenFileInput.files?.[0];
		if (!file) return;
		await setFromFile(file);
		hiddenFileInput.value = "";
	});

	targetInput.addEventListener("input", () => {
		if (targetInput.value.trim().length) {
			hint.textContent = "Using provided URL/data URI.";
			return;
		}
		renderDefaultHint();
	});

	targetInput.addEventListener("paste", async (event: ClipboardEvent) => {
		const items = Array.from(event.clipboardData?.items ?? []);
		const imageItem = items.find(
			(item) => item.kind === "file" && item.type.startsWith("image/"),
		);
		const file = imageItem?.getAsFile();
		if (!file) return;
		event.preventDefault();
		await setFromFile(file);
	});

	targetInput.addEventListener("dragover", (event) => {
		event.preventDefault();
	});

	targetInput.addEventListener("drop", async (event: DragEvent) => {
		event.preventDefault();
		const file = event.dataTransfer?.files?.[0];
		if (!file) return;
		await setFromFile(file);
	});
}

function isAcceptableImageUrl(url: string): boolean {
	return (
		url.startsWith("http://") ||
		url.startsWith("https://") ||
		url.startsWith("data:image/") ||
		url.startsWith("blob:")
	);
}

function normalizeImageOptions(raw: unknown, source: "model" | "user") {
	const obj = raw && typeof raw === "object" ? raw : {};
	const prompt = typeof obj.prompt === "string" ? obj.prompt.trim() : "";
	const mode = IMAGE_MODE_OPTIONS.includes(obj.mode)
		? obj.mode
		: IMAGE_MODE_OPTIONS[0];
	const image_urls =
		source === "user" && Array.isArray(obj.image_urls)
			? obj.image_urls
					.filter((url) => typeof url === "string")
					.map((url) => url.trim())
					.filter((url) => url.length > 0 && isAcceptableImageUrl(url))
					.slice(0, 4)
			: [];
	return { prompt, mode, image_urls };
}

function normalizeAudioOptions(raw: unknown) {
	const obj = raw && typeof raw === "object" ? raw : {};
	const prompt = typeof obj.prompt === "string" ? obj.prompt.trim() : "";
	console.log("PROMPT:", prompt);
	return { prompt };
}

function normalizeVideoOptions(raw: unknown, source: "model" | "user") {
	const obj = raw && typeof raw === "object" ? raw : {};
	const prompt = typeof obj.prompt === "string" ? obj.prompt.trim() : "";
	const ratio = VIDEO_RATIO_OPTIONS.includes(obj.ratio)
		? obj.ratio
		: VIDEO_RATIO_OPTIONS[0];
	const mode = VIDEO_MODE_OPTIONS.includes(obj.mode)
		? obj.mode
		: VIDEO_MODE_OPTIONS[0];

	let duration = DEFAULT_VIDEO_DURATION;
	if (typeof obj.duration === "number" && Number.isFinite(obj.duration)) {
		duration = Math.round(obj.duration);
	} else if (
		typeof obj.duration === "string" &&
		obj.duration.trim().length > 0 &&
		!Number.isNaN(Number(obj.duration))
	) {
		duration = Math.round(Number(obj.duration));
	}
	duration = Math.min(30, Math.max(1, duration));

	const image_urls =
		source === "user" && Array.isArray(obj.image_urls)
			? obj.image_urls
					.filter((url) => typeof url === "string")
					.map((url) => url.trim())
					.filter((url) => url.length > 0 && isAcceptableImageUrl(url))
					.slice(0, 2)
			: [];

	return {
		prompt,
		ratio,
		mode,
		duration,
		image_urls,
	};
}

function getVideoOptionsFromToolCall(call: any) {
	const source = call?.state === "awaiting_input" ? "model" : "user";
	const toolOptions = normalizeVideoOptions(call?.tool_options, source);
	if (toolOptions.prompt) return toolOptions;
	return normalizeVideoOptions(safeParseJSON(call?.arguments), source);
}

function getImageOptionsFromToolCall(call: any) {
	const source = call?.state === "awaiting_input" ? "model" : "user";
	const toolOptions = normalizeImageOptions(call?.tool_options, source);
	if (toolOptions.prompt) return toolOptions;
	return normalizeImageOptions(safeParseJSON(call?.arguments), source);
}

function getAudioOptionsFromToolCall(call: any) {
	const toolOptions = normalizeAudioOptions(call?.tool_options);
	if (toolOptions.prompt) return toolOptions;
	return normalizeAudioOptions(safeParseJSON(call?.arguments));
}

function getAudioOptionsFromToolMessage(call: any) {
	const payload = safeParseJSON(call?.content);
	if (payload && typeof payload === "object" && payload.options) {
		return normalizeAudioOptions(payload.options);
	}
	return null;
}

function getVideoOptionsFromToolMessage(msg: any) {
	const payload = safeParseJSON(msg?.content);
	if (payload && typeof payload === "object" && payload.options) {
		const source = payload.status === "awaiting_input" ? "model" : "user";
		return normalizeVideoOptions(payload.options, source);
	}
	return null;
}

function getImageOptionsFromToolMessage(msg: any) {
	const payload = safeParseJSON(msg?.content);
	if (payload && typeof payload === "object" && payload.options) {
		const source = payload.status === "awaiting_input" ? "model" : "user";
		return normalizeImageOptions(payload.options, source);
	}
	return null;
}

function upsertToolHistoryEntry(
	session: any,
	call: any,
	content: string,
	sessionId?: string,
): void {
	// Search and update directly in the live tree, not the flat clone array.
	// getSessionFlatHistory returns deep-cloned nodes, so mutating them would
	// not affect the actual tree and changes would be lost on next cache miss.
	const root = ensureSessionHistoryRoot(session, sessionId);
	if (root && findAndUpdateMessage(root, `tool-${call.id}`, (msg: any) => {
		msg.content = content;
		msg.name = call.name;
	})) {
		if (sessionId) sessionFlatHistoryCache.delete(sessionId);
		return;
	}
	const toolEntry = {
		id: `tool-${call.id}`,
		timestamp: Date.now(),
		role: "tool",
		tool_call_id: call.id,
		name: call.name,
		content,
	};
	if (!root) {
		setSessionHistoryRoot(session, ensureMessageVersioningShape(toolEntry), sessionId);
		return;
	}
	appendToActiveLeafInPlace(root, [toolEntry]);
	if (sessionId) sessionFlatHistoryCache.delete(sessionId);
}

function setVideoBubbleControlsDisabled(
	bubble: HTMLDivElement,
	disabled: boolean,
): void {
	bubble.querySelectorAll("textarea,select,input,button").forEach((el) => {
		(
			el as
				| HTMLButtonElement
				| HTMLInputElement
				| HTMLTextAreaElement
				| HTMLSelectElement
		).disabled = disabled;
	});
}

function applyVideoOptionsToBubble(bubble: HTMLDivElement, options: any): void {
	const promptEl = bubble.querySelector(
		'[data-video-field="prompt"]',
	) as HTMLTextAreaElement | null;
	const ratioEl = bubble.querySelector(
		'[data-video-field="ratio"]',
	) as HTMLSelectElement | null;
	const modeEl = bubble.querySelector(
		'[data-video-field="mode"]',
	) as HTMLSelectElement | null;
	const durationEl = bubble.querySelector(
		'[data-video-field="duration"]',
	) as HTMLInputElement | null;
	const image1El = bubble.querySelector(
		'[data-video-field="image-1"]',
	) as HTMLInputElement | null;
	const image2El = bubble.querySelector(
		'[data-video-field="image-2"]',
	) as HTMLInputElement | null;

	if (promptEl) promptEl.value = options.prompt || "";
	if (ratioEl) ratioEl.value = options.ratio || VIDEO_RATIO_OPTIONS[0];
	if (modeEl) modeEl.value = options.mode || VIDEO_MODE_OPTIONS[0];
	if (durationEl)
		durationEl.value = String(options.duration ?? DEFAULT_VIDEO_DURATION);
	if (image1El) image1El.value = options.image_urls?.[0] || "";
	if (image2El) image2El.value = options.image_urls?.[1] || "";
}

function collectVideoOptionsFromBubble(bubble: HTMLDivElement) {
	const promptEl = bubble.querySelector(
		'[data-video-field="prompt"]',
	) as HTMLTextAreaElement | null;
	const ratioEl = bubble.querySelector(
		'[data-video-field="ratio"]',
	) as HTMLSelectElement | null;
	const modeEl = bubble.querySelector(
		'[data-video-field="mode"]',
	) as HTMLSelectElement | null;
	const durationEl = bubble.querySelector(
		'[data-video-field="duration"]',
	) as HTMLInputElement | null;
	const image1El = bubble.querySelector(
		'[data-video-field="image-1"]',
	) as HTMLInputElement | null;
	const image2El = bubble.querySelector(
		'[data-video-field="image-2"]',
	) as HTMLInputElement | null;

	const options = normalizeVideoOptions(
		{
			prompt: promptEl?.value ?? "",
			ratio: ratioEl?.value ?? VIDEO_RATIO_OPTIONS[0],
			mode: modeEl?.value ?? VIDEO_MODE_OPTIONS[0],
			duration: durationEl?.value ?? DEFAULT_VIDEO_DURATION,
			image_urls: [image1El?.value ?? "", image2El?.value ?? ""],
		},
		"user",
	);

	return options;
}

function applyImageOptionsToBubble(bubble: HTMLDivElement, options: any): void {
	const promptEl = bubble.querySelector(
		'[data-image-field="prompt"]',
	) as HTMLTextAreaElement | null;
	const modeEl = bubble.querySelector(
		'[data-image-field="mode"]',
	) as HTMLSelectElement | null;
	const image1El = bubble.querySelector(
		'[data-image-field="image-1"]',
	) as HTMLInputElement | null;
	const image2El = bubble.querySelector(
		'[data-image-field="image-2"]',
	) as HTMLInputElement | null;
	const image3El = bubble.querySelector(
		'[data-image-field="image-3"]',
	) as HTMLInputElement | null;
	const image4El = bubble.querySelector(
		'[data-image-field="image-4"]',
	) as HTMLInputElement | null;
	if (promptEl) promptEl.value = options.prompt || "";
	if (modeEl) modeEl.value = options.mode || IMAGE_MODE_OPTIONS[0];
	if (image1El) image1El.value = options.image_urls?.[0] || "";
	if (image2El) image2El.value = options.image_urls?.[1] || "";
	if (image3El) image3El.value = options.image_urls?.[2] || "";
	if (image4El) image4El.value = options.image_urls?.[3] || "";
}

function collectImageOptionsFromBubble(bubble: HTMLDivElement) {
	const promptEl = bubble.querySelector(
		'[data-image-field="prompt"]',
	) as HTMLTextAreaElement | null;
	const modeEl = bubble.querySelector(
		'[data-image-field="mode"]',
	) as HTMLSelectElement | null;
	const image1El = bubble.querySelector(
		'[data-image-field="image-1"]',
	) as HTMLInputElement | null;
	const image2El = bubble.querySelector(
		'[data-image-field="image-2"]',
	) as HTMLInputElement | null;
	const image3El = bubble.querySelector(
		'[data-image-field="image-3"]',
	) as HTMLInputElement | null;
	const image4El = bubble.querySelector(
		'[data-image-field="image-4"]',
	) as HTMLInputElement | null;
	return normalizeImageOptions(
		{
			prompt: promptEl?.value ?? "",
			mode: modeEl?.value ?? IMAGE_MODE_OPTIONS[0],
			image_urls: [
				image1El?.value ?? "",
				image2El?.value ?? "",
				image3El?.value ?? "",
				image4El?.value ?? "",
			],
		},
		"user",
	);
}

function applyAudioOptionsToBubble(bubble: HTMLDivElement, options: any): void {
	const promptEl = bubble.querySelector(
		'[data-audio-field="prompt"]',
	) as HTMLTextAreaElement | null;
	if (promptEl) promptEl.value = options.prompt || "";
}

function collectAudioOptionsFromBubble(bubble: HTMLDivElement) {
	const promptEl = bubble.querySelector(
		'[data-audio-field="prompt"]',
	) as HTMLTextAreaElement | null;
	return normalizeAudioOptions({
		prompt: promptEl?.value ?? "",
	});
}

function setVideoBubbleStatus(
	bubble: HTMLDivElement,
	statusText: string,
	isError = false,
): void {
	const statusEl = bubble.querySelector(
		".video-tool-status",
	) as HTMLDivElement | null;
	if (!statusEl) return;
	statusEl.textContent = statusText;
	statusEl.classList.toggle("error", isError);
}

function setLiveToolBubbleState(
	toolCallId: string,
	toolName: string,
	state: string,
	result?: string,
): void {
	const bubble = liveToolBubbles.get(toolCallId);
	if (!bubble) return;

	const label =
		toolName === "generate_image"
			? "Image"
			: toolName === "generate_audio"
				? "Music/SFX"
				: "Video";

	if (state === "awaiting_input") {
		setVideoBubbleControlsDisabled(bubble, false);
		if (toolName === "generate_image") {
			setVideoBubbleStatus(bubble, "Review options, optionally upload images, then generate.");
			return;
		}
		if (toolName === "generate_audio") {
			setVideoBubbleStatus(bubble, "Review prompt, then generate.");
			return;
		}
		setVideoBubbleStatus(
			bubble,
			"Review options, optionally upload images, then generate.",
		);
		return;
	}

	if (state === "pending") {
		setVideoBubbleControlsDisabled(bubble, true);
		setVideoBubbleStatus(bubble, `Generating ${label.toLowerCase()}...`);
		return;
	}

	if (state === "resolved") {
		setVideoBubbleControlsDisabled(bubble, true);
		setVideoBubbleStatus(bubble, result || `${label} generated.`);
		return;
	}

	if (state === "canceled") {
		setVideoBubbleControlsDisabled(bubble, true);
		setVideoBubbleStatus(bubble, result || `${label} generation canceled.`);
		return;
	}

	setVideoBubbleControlsDisabled(bubble, true);
	setVideoBubbleStatus(bubble, result || `${label} tool request finished.`);
}

function createOptionSummaryElement(options: any): HTMLDivElement {
	const summary = document.createElement("div");
	summary.className = "video-tool-summary";

	const rows: Array<[string, string]> = [
		["Prompt", options.prompt || "(none)"],
		["Ratio", options.ratio || VIDEO_RATIO_OPTIONS[0]],
		["Mode", options.mode || VIDEO_MODE_OPTIONS[0]],
		["Duration", `${options.duration ?? DEFAULT_VIDEO_DURATION}s`],
		[
			"Image URLs",
			options.image_urls?.length ? options.image_urls.join("\n") : "None",
		],
	];

	for (const [label, value] of rows) {
		const row = document.createElement("div");
		row.className = "video-tool-summary-row";

		const labelEl = document.createElement("span");
		labelEl.className = "video-tool-label";
		labelEl.textContent = label;

		const valueEl = document.createElement("span");
		valueEl.className = "video-tool-value";
		valueEl.textContent = value;

		row.appendChild(labelEl);
		row.appendChild(valueEl);
		summary.appendChild(row);
	}

	return summary;
}

function createToolSummaryElement(
	rows: Array<[string, string | HTMLElement]>,
): HTMLDivElement {
	const summary = document.createElement("div");
	summary.className = "video-tool-summary";

	for (const [label, value] of rows) {
		summary.appendChild(createToolSummaryRow(label, value));
	}

	return summary;
}

function createToolSummaryRow(
	label: string,
	value: string | HTMLElement,
): HTMLDivElement {
	const row = document.createElement("div");
	row.className = "video-tool-summary-row";

	const labelEl = document.createElement("span");
	labelEl.className = "video-tool-label";
	labelEl.textContent = label;

	const valueEl = document.createElement("span");
	valueEl.className = "video-tool-value";
	if (typeof value === "string") {
		valueEl.textContent = value;
	} else {
		valueEl.appendChild(value);
	}

	row.appendChild(labelEl);
	row.appendChild(valueEl);
	return row;
}

function truncateToolValue(value: string, maxChars = 100): string {
	if (value.length <= maxChars) return value;
	return `${value.slice(0, maxChars)}...`;
}

function createCopyableToolValueElement(
	value: string,
	maxChars = 100,
): HTMLDivElement {
	const wrapper = document.createElement("div");
	wrapper.className = "video-tool-copyable";

	const text = document.createElement("span");
	text.className = "video-tool-copyable-text";
	text.textContent = truncateToolValue(value, maxChars);
	text.title = value.length <= 2048 ? value : `${value.slice(0, 2048)}...`;

	const copyBtn = document.createElement("button");
	copyBtn.type = "button";
	copyBtn.className = "video-tool-copy-btn";
	copyBtn.textContent = "Copy";

	copyBtn.addEventListener("click", async () => {
		try {
			await navigator.clipboard.writeText(value);
			copyBtn.textContent = "Copied";
			setTimeout(() => {
				copyBtn.textContent = "Copy";
			}, 1200);
		} catch {
			copyBtn.textContent = "Error";
			setTimeout(() => {
				copyBtn.textContent = "Copy";
			}, 1200);
		}
	});

	wrapper.appendChild(text);
	wrapper.appendChild(copyBtn);
	return wrapper;
}

function createLiveVideoToolBubble(
	toolCallId: string,
	options: any,
): HTMLDivElement {
	const bubble = document.createElement("div");
	bubble.className = "chat-bubble tool-bubble video-tool-bubble";
	bubble.setAttribute("data-tool-call-id", toolCallId);

	const header = document.createElement("div");
	header.className = "tool-header";
	header.textContent = "Video Generation Request";

	const status = document.createElement("div");
	status.className = "video-tool-status";
	status.textContent =
		"Review options, add image URLs if needed, then generate.";

	const promptLabel = document.createElement("label");
	promptLabel.className = "video-tool-field";
	promptLabel.textContent = "Prompt";

	const promptInput = document.createElement("textarea");
	promptInput.className = "video-tool-input";
	promptInput.setAttribute("data-video-field", "prompt");
	promptInput.rows = 2;

	const optionRow = document.createElement("div");
	optionRow.className = "video-tool-grid";

	const ratioWrap = document.createElement("label");
	ratioWrap.className = "video-tool-field";
	ratioWrap.textContent = "Ratio";
	const ratioSelect = document.createElement("select");
	ratioSelect.className = "video-tool-input";
	ratioSelect.setAttribute("data-video-field", "ratio");
	for (const ratio of VIDEO_RATIO_OPTIONS) {
		const opt = document.createElement("option");
		opt.value = ratio;
		opt.textContent = ratio;
		ratioSelect.appendChild(opt);
	}
	ratioWrap.appendChild(ratioSelect);

	const modeWrap = document.createElement("label");
	modeWrap.className = "video-tool-field";
	modeWrap.textContent = "Mode";
	const modeSelect = document.createElement("select");
	modeSelect.className = "video-tool-input";
	modeSelect.setAttribute("data-video-field", "mode");
	for (const mode of VIDEO_MODE_OPTIONS) {
		const opt = document.createElement("option");
		opt.value = mode;
		opt.textContent = mode;
		modeSelect.appendChild(opt);
	}
	modeWrap.appendChild(modeSelect);

	const durationWrap = document.createElement("label");
	durationWrap.className = "video-tool-field";
	durationWrap.textContent = "Duration (s)";
	const durationInput = document.createElement("input");
	durationInput.className = "video-tool-input";
	durationInput.type = "number";
	durationInput.min = "1";
	durationInput.max = "30";
	durationInput.step = "1";
	durationInput.setAttribute("data-video-field", "duration");
	durationWrap.appendChild(durationInput);

	optionRow.appendChild(ratioWrap);
	optionRow.appendChild(modeWrap);
	optionRow.appendChild(durationWrap);

	const imageGrid = document.createElement("div");
	imageGrid.className = "video-tool-grid video-tool-images";

	const image1Wrap = document.createElement("label");
	image1Wrap.className = "video-tool-field";
	image1Wrap.textContent = "Image 1";
	const image1Input = document.createElement("input");
	image1Input.className = "video-tool-input";
	image1Input.type = "text";
	image1Input.placeholder = "https://... or data URI";
	image1Input.setAttribute("data-video-field", "image-1");
	image1Wrap.appendChild(image1Input);
	attachAutoImageUpload(image1Wrap, image1Input);

	const image2Wrap = document.createElement("label");
	image2Wrap.className = "video-tool-field";
	image2Wrap.textContent = "Image 2";
	const image2Input = document.createElement("input");
	image2Input.className = "video-tool-input";
	image2Input.type = "text";
	image2Input.placeholder = "https://... or data URI";
	image2Input.setAttribute("data-video-field", "image-2");
	image2Wrap.appendChild(image2Input);
	attachAutoImageUpload(image2Wrap, image2Input);

	imageGrid.appendChild(image1Wrap);
	imageGrid.appendChild(image2Wrap);

	const actions = document.createElement("div");
	actions.className = "video-tool-actions";

	const generateBtn = document.createElement("button");
	generateBtn.type = "button";
	generateBtn.className = "video-tool-btn primary";
	generateBtn.textContent = "Generate";

	const cancelBtn = document.createElement("button");
	cancelBtn.type = "button";
	cancelBtn.className = "video-tool-btn";
	cancelBtn.textContent = "Cancel";

	generateBtn.addEventListener("click", async () => {
		const selectedOptions = collectVideoOptionsFromBubble(bubble);
		if (!selectedOptions.prompt) {
			setVideoBubbleStatus(bubble, "Prompt is required.", true);
			return;
		}
		if (!enforceLimit("videosDaily")) {
			setVideoBubbleStatus(
				bubble,
				"Video limit reached for your current plan.",
				true,
			);
			return;
		}

		setVideoBubbleControlsDisabled(bubble, true);
		setVideoBubbleStatus(bubble, "Submitting video options...");
		try {
			const accepted = await window.ollama.resolveVideoToolCall(
				toolCallId,
				selectedOptions,
			);
			if (!accepted) {
				setVideoBubbleControlsDisabled(bubble, false);
				setVideoBubbleStatus(
					bubble,
					"Request expired. Try again with a new prompt.",
					true,
				);
				return;
			}
			setVideoBubbleStatus(bubble, "Generating video...");
		} catch (err: any) {
			setVideoBubbleControlsDisabled(bubble, false);
			setVideoBubbleStatus(
				bubble,
				`Failed to submit options: ${String(err)}`,
				true,
			);
		}
	});

	cancelBtn.addEventListener("click", async () => {
		setVideoBubbleControlsDisabled(bubble, true);
		setVideoBubbleStatus(bubble, "Canceling video request...");
		try {
			const accepted = await window.ollama.resolveVideoToolCall(
				toolCallId,
				null,
			);
			if (!accepted) {
				setVideoBubbleStatus(
					bubble,
					"Request expired. Try again with a new prompt.",
					true,
				);
				return;
			}
			setVideoBubbleStatus(bubble, "Video generation canceled.");
		} catch (err: any) {
			setVideoBubbleControlsDisabled(bubble, false);
			setVideoBubbleStatus(
				bubble,
				`Failed to cancel request: ${String(err)}`,
				true,
			);
		}
	});

	actions.appendChild(generateBtn);
	actions.appendChild(cancelBtn);

	promptLabel.appendChild(promptInput);

	bubble.appendChild(header);
	bubble.appendChild(status);
	bubble.appendChild(promptLabel);
	bubble.appendChild(optionRow);
	bubble.appendChild(imageGrid);
	bubble.appendChild(actions);

	applyVideoOptionsToBubble(bubble, options);
	return bubble;
}

function createLiveImageToolBubble(
	toolCallId: string,
	options: any,
): HTMLDivElement {
	const bubble = document.createElement("div");
	bubble.className = "chat-bubble tool-bubble video-tool-bubble";
	bubble.setAttribute("data-tool-call-id", toolCallId);

	const header = document.createElement("div");
	header.className = "tool-header";
	header.textContent = "Image Generation Request";

	const status = document.createElement("div");
	status.className = "video-tool-status";
	status.textContent = "Review options, optionally upload images, then generate.";

	const promptLabel = document.createElement("label");
	promptLabel.className = "video-tool-field";
	promptLabel.textContent = "Prompt";
	const promptInput = document.createElement("textarea");
	promptInput.className = "video-tool-input";
	promptInput.setAttribute("data-image-field", "prompt");
	promptInput.rows = 2;
	promptLabel.appendChild(promptInput);

	const modeLabel = document.createElement("label");
	modeLabel.className = "video-tool-field";
	modeLabel.textContent = "Mode";
	const modeSelect = document.createElement("select");
	modeSelect.className = "video-tool-input";
	modeSelect.setAttribute("data-image-field", "mode");
	for (const mode of IMAGE_MODE_OPTIONS) {
		const opt = document.createElement("option");
		opt.value = mode;
		opt.textContent = mode;
		modeSelect.appendChild(opt);
	}
	modeLabel.appendChild(modeSelect);

	const imageGrid = document.createElement("div");
	imageGrid.className = "video-tool-grid video-tool-images";

	const image1Wrap = document.createElement("label");
	image1Wrap.className = "video-tool-field";
	image1Wrap.textContent = "Image 1";
	const image1Input = document.createElement("input");
	image1Input.className = "video-tool-input";
	image1Input.type = "text";
	image1Input.placeholder = "https://... or data URI";
	image1Input.setAttribute("data-image-field", "image-1");
	image1Wrap.appendChild(image1Input);
	attachAutoImageUpload(image1Wrap, image1Input);

	const image2Wrap = document.createElement("label");
	image2Wrap.className = "video-tool-field";
	image2Wrap.textContent = "Image 2";
	const image2Input = document.createElement("input");
	image2Input.className = "video-tool-input";
	image2Input.type = "text";
	image2Input.placeholder = "https://... or data URI";
	image2Input.setAttribute("data-image-field", "image-2");
	image2Wrap.appendChild(image2Input);
	attachAutoImageUpload(image2Wrap, image2Input);

	const image3Wrap = document.createElement("label");
	image3Wrap.className = "video-tool-field";
	image3Wrap.textContent = "Image 3";
	const image3Input = document.createElement("input");
	image3Input.className = "video-tool-input";
	image3Input.type = "text";
	image3Input.placeholder = "https://... or data URI";
	image3Input.setAttribute("data-image-field", "image-3");
	image3Wrap.appendChild(image3Input);
	attachAutoImageUpload(image3Wrap, image3Input);

	const image4Wrap = document.createElement("label");
	image4Wrap.className = "video-tool-field";
	image4Wrap.textContent = "Image 4";
	const image4Input = document.createElement("input");
	image4Input.className = "video-tool-input";
	image4Input.type = "text";
	image4Input.placeholder = "https://... or data URI";
	image4Input.setAttribute("data-image-field", "image-4");
	image4Wrap.appendChild(image4Input);
	attachAutoImageUpload(image4Wrap, image4Input);

	imageGrid.appendChild(image1Wrap);
	imageGrid.appendChild(image2Wrap);
	imageGrid.appendChild(image3Wrap);
	imageGrid.appendChild(image4Wrap);

	const actions = document.createElement("div");
	actions.className = "video-tool-actions";

	const generateBtn = document.createElement("button");
	generateBtn.type = "button";
	generateBtn.className = "video-tool-btn primary";
	generateBtn.textContent = "Generate";
	generateBtn.addEventListener("click", async () => {
		const selectedOptions = collectImageOptionsFromBubble(bubble);
		if (!selectedOptions.prompt) {
			setVideoBubbleStatus(bubble, "Prompt is required.", true);
			return;
		}
		if (!enforceLimit("imagesDaily")) {
			setVideoBubbleStatus(
				bubble,
				"Image limit reached for your current plan.",
				true,
			);
			return;
		}

		setVideoBubbleControlsDisabled(bubble, true);
		setVideoBubbleStatus(bubble, "Submitting image options...");
		try {
			const accepted = await window.ollama.resolveImageToolCall(
				toolCallId,
				selectedOptions,
			);
			if (!accepted) {
				setVideoBubbleControlsDisabled(bubble, false);
				setVideoBubbleStatus(
					bubble,
					"Request expired. Try again with a new prompt.",
					true,
				);
				return;
			}
			setVideoBubbleStatus(bubble, "Generating image...");
		} catch (err: any) {
			setVideoBubbleControlsDisabled(bubble, false);
			setVideoBubbleStatus(
				bubble,
				`Failed to submit options: ${String(err)}`,
				true,
			);
		}
	});

	const cancelBtn = document.createElement("button");
	cancelBtn.type = "button";
	cancelBtn.className = "video-tool-btn";
	cancelBtn.textContent = "Cancel";
	cancelBtn.addEventListener("click", async () => {
		setVideoBubbleControlsDisabled(bubble, true);
		setVideoBubbleStatus(bubble, "Canceling image request...");
		try {
			const accepted = await window.ollama.resolveImageToolCall(
				toolCallId,
				null,
			);
			if (!accepted) {
				setVideoBubbleStatus(
					bubble,
					"Request expired. Try again with a new prompt.",
					true,
				);
				return;
			}
			setVideoBubbleStatus(bubble, "Image generation canceled.");
		} catch (err: any) {
			setVideoBubbleControlsDisabled(bubble, false);
			setVideoBubbleStatus(
				bubble,
				`Failed to cancel request: ${String(err)}`,
				true,
			);
		}
	});

	actions.appendChild(generateBtn);
	actions.appendChild(cancelBtn);

	bubble.appendChild(header);
	bubble.appendChild(status);
	bubble.appendChild(promptLabel);
	bubble.appendChild(modeLabel);
	bubble.appendChild(imageGrid);
	bubble.appendChild(actions);
	applyImageOptionsToBubble(bubble, options);
	return bubble;
}

function createLiveAudioToolBubble(
	toolCallId: string,
	options: any,
): HTMLDivElement {
	const bubble = document.createElement("div");
	bubble.className = "chat-bubble tool-bubble video-tool-bubble";
	bubble.setAttribute("data-tool-call-id", toolCallId);

	const header = document.createElement("div");
	header.className = "tool-header";
	header.textContent = "Music/SFX Generation Request";

	const status = document.createElement("div");
	status.className = "video-tool-status";
	status.textContent = "Review prompt, then generate.";

	const promptLabel = document.createElement("label");
	promptLabel.className = "video-tool-field";
	promptLabel.textContent = "Prompt";
	const promptInput = document.createElement("textarea");
	promptInput.className = "video-tool-input";
	promptInput.setAttribute("data-audio-field", "prompt");
	promptInput.rows = 2;
	promptLabel.appendChild(promptInput);

	const actions = document.createElement("div");
	actions.className = "video-tool-actions";

	const generateBtn = document.createElement("button");
	generateBtn.type = "button";
	generateBtn.className = "video-tool-btn primary";
	generateBtn.textContent = "Generate";
	generateBtn.addEventListener("click", async () => {
		const selectedOptions = collectAudioOptionsFromBubble(bubble);
		if (!selectedOptions.prompt) {
			setVideoBubbleStatus(bubble, "Prompt is required.", true);
			return;
		}
		if (!enforceLimit("audioWeekly")) {
			setVideoBubbleStatus(
				bubble,
				"Audio limit reached for your current plan.",
				true,
			);
			return;
		}

		setVideoBubbleControlsDisabled(bubble, true);
		setVideoBubbleStatus(bubble, "Submitting audio prompt...");
		try {
			const accepted = await window.ollama.resolveAudioToolCall(
				toolCallId,
				selectedOptions,
			);
			if (!accepted) {
				setVideoBubbleControlsDisabled(bubble, false);
				setVideoBubbleStatus(
					bubble,
					"Request expired. Try again with a new prompt.",
					true,
				);
				return;
			}
			setVideoBubbleStatus(bubble, "Generating music/SFX...");
		} catch (err: any) {
			setVideoBubbleControlsDisabled(bubble, false);
			setVideoBubbleStatus(
				bubble,
				`Failed to submit prompt: ${String(err)}`,
				true,
			);
		}
	});

	const cancelBtn = document.createElement("button");
	cancelBtn.type = "button";
	cancelBtn.className = "video-tool-btn";
	cancelBtn.textContent = "Cancel";
	cancelBtn.addEventListener("click", async () => {
		setVideoBubbleControlsDisabled(bubble, true);
		setVideoBubbleStatus(bubble, "Canceling audio request...");
		try {
			const accepted = await window.ollama.resolveAudioToolCall(
				toolCallId,
				null,
			);
			if (!accepted) {
				setVideoBubbleStatus(
					bubble,
					"Request expired. Try again with a new prompt.",
					true,
				);
				return;
			}
			setVideoBubbleStatus(bubble, "Audio generation canceled.");
		} catch (err: any) {
			setVideoBubbleControlsDisabled(bubble, false);
			setVideoBubbleStatus(
				bubble,
				`Failed to cancel request: ${String(err)}`,
				true,
			);
		}
	});

	actions.appendChild(generateBtn);
	actions.appendChild(cancelBtn);

	bubble.appendChild(header);
	bubble.appendChild(status);
	bubble.appendChild(promptLabel);
	bubble.appendChild(actions);
	applyAudioOptionsToBubble(bubble, options);
	return bubble;
}

window.ollama.onNewAsset((msg) => {
	console.log("Received new asset:", msg);

	const targetSessionId = activeToolSessionId || currentSessionId;
	if (!targetSessionId || !sessions[targetSessionId]) return;
	const shouldRender = targetSessionId === currentSessionId;
	console.log("Current session ID:", targetSessionId);

	const session = sessions[targetSessionId];
	const flatHistory = getSessionFlatHistory(session, targetSessionId);
	const last = flatHistory.at(-1);
	const content = String(msg.content || "");
	const mimeType =
		typeof msg.mimeType === "string" && msg.mimeType.trim()
			? msg.mimeType.trim()
			: msg.role === "image"
				? "image/png"
				: msg.role === "video"
					? "video/mp4"
					: msg.role === "audio"
						? "audio/mpeg"
						: "";

	if (last?.role === msg.role && last?.content === content) return;

	if (
		["image", "video", "audio", "file"].includes(last?.role) &&
		last.content === content
	) {
		return;
	}

	const root = ensureSessionHistoryRoot(session, targetSessionId);
	const mediaEntry = {
		id: `${msg.role}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
		timestamp: Date.now(),
		role: msg.role,
		content,
		...(mimeType ? { mimeType } : {}),
		...(msg.name ? { name: msg.name } : {}),
	};
	if (!root) {
		setSessionHistoryRoot(session, ensureMessageVersioningShape(mediaEntry), targetSessionId);
	} else {
		appendToActiveLeafInPlace(root, [mediaEntry]);
		sessionFlatHistoryCache.delete(targetSessionId);
	}
	if (msg.role === "image") {
		bumpUsage("imagesDaily");
	}
	if (msg.role === "video") {
		bumpUsage("videosDaily");
	}
	if (msg.role === "audio") {
		bumpUsage("audioWeekly");
	}

	void window.ollama.save(sessions);
	if (shouldRender) {
		renderAsset(msg.role, content, mimeType || undefined, msg.name);
	}
});

window.ollama.onToolCall((call) => {
	const targetSessionId = activeToolSessionId || currentSessionId;
	if (!targetSessionId || !sessions[targetSessionId]) return;
	const shouldRender = targetSessionId === currentSessionId;
	const session = sessions[targetSessionId];

	if (call.name === "generate_video") {
		const options = getVideoOptionsFromToolCall(call);
		const payload: Record<string, unknown> = {
			status: call.state,
			options,
		};
		if (typeof call.result === "string" && call.result.length > 0) {
			payload.message = call.result;
		}

		upsertToolHistoryEntry(session, call, JSON.stringify(payload), targetSessionId);
		if (shouldRender) {
			let bubble = liveToolBubbles.get(call.id);
			if (!bubble) {
				bubble = createLiveVideoToolBubble(call.id, options);
				liveToolBubbles.set(call.id, bubble);
				chatBox.appendChild(bubble);
			}
			applyVideoOptionsToBubble(bubble, options);
			setLiveToolBubbleState(
				call.id,
				call.name,
				call.state,
				typeof call.result === "string" ? call.result : undefined,
			);
			if (autoScroll) chatBox.scrollTop = chatBox.scrollHeight;
		}

		void window.ollama.save(sessions);
		return;
	}

	if (call.name === "generate_image") {
		console.log("Processing generate_image tool call:", call);
		const options = getImageOptionsFromToolCall(call);
		const payload = {
			status: call.state,
			options,
		};
		if (typeof call.result === "string" && call.result.length > 0) {
			payload.message = call.result;
		}

		upsertToolHistoryEntry(session, call, JSON.stringify(payload), targetSessionId);
		if (shouldRender) {
			let bubble = liveToolBubbles.get(call.id);
			if (!bubble) {
				bubble = createLiveImageToolBubble(call.id, options);
				liveToolBubbles.set(call.id, bubble);
				chatBox.appendChild(bubble);
			}
			applyImageOptionsToBubble(bubble, options);
			setLiveToolBubbleState(
				call.id,
				call.name,
				call.state,
				typeof call.result === "string" ? call.result : undefined,
			);
			if (autoScroll) chatBox.scrollTop = chatBox.scrollHeight;
		}

		void window.ollama.save(sessions);
		return;
	}

	if (call.name === "generate_audio") {
		console.log("Processing generate_audio tool call:", call);
		const options = getAudioOptionsFromToolCall(call);
		console.log(options);
		const payload = {
			status: call.state,
			options,
		};
		if (typeof call.result === "string" && call.result.length > 0) {
			payload.message = call.result;
		}
		upsertToolHistoryEntry(session, call, JSON.stringify(payload), targetSessionId);

		if (shouldRender) {
			let bubble = liveToolBubbles.get(call.id);
			if (!bubble) {
				bubble = createLiveAudioToolBubble(call.id, options);
				liveToolBubbles.set(call.id, bubble);
				chatBox.appendChild(bubble);
			}
			applyAudioOptionsToBubble(bubble, options);
			setLiveToolBubbleState(
				call.id,
				call.name,
				call.state,
				typeof call.result === "string" ? call.result : undefined,
			);
			if (autoScroll) chatBox.scrollTop = chatBox.scrollHeight;
		}

		void window.ollama.save(sessions);
		return;
	}

	if (call.state === "pending") {
		upsertToolHistoryEntry(session, call, "⏳ Running…", targetSessionId);
		void window.ollama.save(sessions);
		return;
	}

	if (call.state === "awaiting_approval") {
		const toolTitle =
			typeof call?.customTool?.name === "string" && call.customTool.name.trim()
				? call.customTool.name.trim()
				: call.name;
		const toolAuthor =
			typeof call?.customTool?.authorEmail === "string"
				? call.customTool.authorEmail
				: "Unknown author";
		const toolLanguage =
			typeof call?.customTool?.language === "string"
				? call.customTool.language
				: "Unknown language";
		const safeToolTitle = escapeHtmlUnsafe(toolTitle);
		const safeToolAuthor = escapeHtmlUnsafe(toolAuthor);
		const safeToolLanguage = escapeHtmlUnsafe(toolLanguage);
		const safeToolId = escapeHtmlUnsafe(call?.customTool?.id || "unknown id");
		upsertToolHistoryEntry(
			session,
			call,
			`⚠️ Awaiting permission to run custom tool "${toolTitle}".`,
			targetSessionId,
		);
		void window.ollama.save(sessions);

		void (async () => {
			const argsText =
				typeof call.arguments === "string" && call.arguments.trim().length > 0
					? call.arguments
					: "{}";
			const source =
				typeof call?.customTool?.id === "string"
					? await window.ollama.getCustomToolSource(call.customTool.id).catch(() => null)
					: null;
			const sourceCode = source?.code || "Source code could not be loaded.";
			const sourceHash = source?.manifest?.codeHash || call?.customTool?.codeHash || "unknown";
			const privateInputs: CustomToolUserInput[] =
				source?.manifest?.userInputs ||
				(Array.isArray(call?.customTool?.userInputs) ? call.customTool.userInputs : []);
			const safeSourceHash = escapeHtmlUnsafe(sourceHash);
			const safeCodeFile = escapeHtmlUnsafe(source?.manifest?.codeFile || "unknown file");
			const privateInputHtml = privateInputs.length
				? privateInputs
						.map((input, index) => {
							const safeLabel = escapeHtmlUnsafe(input.label || input.name);
							const safeDescription = escapeHtmlUnsafe(input.description || "");
							return `
								<label class=\"custom-tool-private-input\">
									<span>${safeLabel}${input.required === false ? "" : " *"}</span>
									<input
										id=\"custom-tool-private-input-${index}\"
										type=\"${input.secret === false ? "text" : "password"}\"
										autocomplete=\"off\"
										data-private-input-name=\"${escapeHtmlUnsafe(input.name)}\"
										data-private-input-required=\"${String(input.required !== false)}\" />
									${safeDescription ? `<small>${safeDescription}</small>` : ""}
								</label>
							`;
						})
						.join("")
				: "";
			customToolModal.open({
				title: "Run Custom Tool?",
				html: `
					<div class=\"custom-tool-run-review\">
						<p><strong>${safeToolTitle}</strong> (${safeToolId}) wants to run.</p>
						<p>Publisher: ${safeToolAuthor}</p>
						<p>Language: ${safeToolLanguage}</p>
						<p>Code: ${safeCodeFile}</p>
						<p>sha256: <code>${safeSourceHash}</code></p>
						<p class=\"custom-tool-run-warning\">
							This is custom code. Only run tools you trust. Malicious tools can harm your computer or steal data.
						</p>
						<details open>
							<summary>Source code</summary>
							<pre>${escapeHtmlUnsafe(sourceCode)}</pre>
						</details>
						<details>
							<summary>Arguments</summary>
							<pre>${escapeHtmlUnsafe(argsText)}</pre>
						</details>
					</div>
				`,
				actions: [
					{
						id: "deny-custom-tool-call",
						label: "Cancel",
						onClick: async () => {
							await window.ollama.resolveCustomToolCall(call.id, false);
							customToolModal.close();
						},
					},
					{
						id: "continue-custom-tool-call",
						label: "Continue",
						onClick: () => {
							customToolModal.close();
							customToolModal.open({
								title: "Confirm Tool Execution",
								html: `
									<div class=\"custom-tool-run-review\">
										<p><strong>${safeToolTitle}</strong> will run local code on this computer.</p>
										${privateInputHtml ? `<div class=\"custom-tool-private-inputs\"><strong>Private user inputs</strong>${privateInputHtml}</div>` : ""}
										<label class=\"custom-tool-checkbox\">
											<input id=\"custom-tool-run-allow-env\" type=\"checkbox\" />
											<span>Allow this run to access environment variables</span>
										</label>
										<p>Type <code>RUN</code> to confirm.</p>
										<input id=\"custom-tool-run-confirm-input\" class=\"custom-tool-run-confirm-input\" autocomplete=\"off\" />
									</div>
								`,
								actions: [
									{
										id: "deny-custom-tool-call-final",
										label: "Cancel",
										onClick: async () => {
											await window.ollama.resolveCustomToolCall(call.id, false);
											customToolModal.close();
										},
									},
									{
										id: "approve-custom-tool-call",
										label: "Run Code",
										onClick: async () => {
											const confirmation =
												(document.getElementById("custom-tool-run-confirm-input") as HTMLInputElement | null)?.value?.trim() || "";
											if (confirmation !== "RUN") {
												showNotification({ type: "warning", message: "Type RUN to confirm tool execution." });
												return;
											}
											const userInputs: Record<string, unknown> = {};
											for (const input of Array.from(document.querySelectorAll<HTMLInputElement>("[data-private-input-name]"))) {
												const name = input.getAttribute("data-private-input-name") || "";
												const required = input.getAttribute("data-private-input-required") === "true";
												if (required && !input.value.trim()) {
													showNotification({ type: "warning", message: "Fill in required private inputs before running." });
													return;
												}
												if (name && input.value) userInputs[name] = input.value;
											}
											await window.ollama.resolveCustomToolCall(call.id, {
												approved: true,
												userInputs,
												allowEnvironment: Boolean(
													(document.getElementById("custom-tool-run-allow-env") as HTMLInputElement | null)?.checked,
												),
											});
											customToolModal.close();
										},
									},
								],
							});
						},
					},
				],
			});
		})();
		return;
	}

	if (call.state === "resolved") {
		upsertToolHistoryEntry(
			session,
			call,
			typeof call.result === "string" ? call.result : "✅ Done",
			targetSessionId,
		);
		void window.ollama.save(sessions);
		return;
	}

	if (call.state === "canceled") {
		upsertToolHistoryEntry(
			session,
			call,
			typeof call.result === "string"
				? call.result
				: "Tool request canceled.",
			targetSessionId,
		);
		void window.ollama.save(sessions);
	}
});

function openAddHostDialog() {
	modal.open({
		html: `
			<h3>Add Remote Host</h3>
			<p style="opacity:.7">
				Enter the remote host IP or URL
			</p>

			<input id="new-host-url"
				   placeholder="http://1.2.3.4:52458"
				   style="width:100%;margin-bottom:8px" />

			<input id="new-host-alias"
				   placeholder="Alias (optional, max 20 chars)"
				   maxlength="20"
				   style="width:100%;margin-bottom:12px" />

			<div style="display:flex; gap:8px;">
				<button id="confirm-add-host">Add</button>
				<button id="cancel-add-host">Cancel</button>
			</div>
		`,
	});

	document
		.getElementById("cancel-add-host")
		?.addEventListener("click", () => {
			modal.close();
			if (hostSelect) {
				hostSelect.value = "local";
				localStorage.setItem("host_select", "local");
				reloadModelsForHost("local");
			}
		});

	document
		.getElementById("confirm-add-host")
		?.addEventListener("click", () => {
			let url = (
				document.getElementById("new-host-url") as HTMLInputElement
			).value.trim();
			const alias = (
				document.getElementById("new-host-alias") as HTMLInputElement
			).value
				.trim()
				.substring(0, 20);

			if (!url) return;

			if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
			if (!/:\d+\/?$/.test(url)) url = url.replace(/\/+$/, "") + ":52458";
			url = url.replace(/\/+$/, "");

			const remotesStored: RemoteHost[] = JSON.parse(
				localStorage.getItem("remote_hosts") || "[]",
			);

			if (!remotesStored.some((r) => r.url === url)) {
				remotesStored.push({ url, alias });
				localStorage.setItem(
					"remote_hosts",
					JSON.stringify(remotesStored),
				);
			}

			updateHostSelectOptions();

			const sel = `remote:${url}`;
			hostSelect!.value = sel;
			localStorage.setItem("host_select", sel);

			modal.close();
			reloadModelsForHost(sel);
		});
}

modelSelect.addEventListener("change", setToolSupport);

textarea.addEventListener("input", updateTextareaState);
