/**
 * Tool Settings Manager
 * Handles persistent storage and synchronization of tool enable/disable settings
 */

export interface ToolSettings {
	webSearch: boolean;
	imageGen: boolean;
	videoGen: boolean;
	audioGen: boolean;
	presentationGen: boolean;
	searchEngines: string[]; // ["duckduckgo", "ollama"]
	customToolIds: string[];
}

type SettingsChangeCallback = (settings: ToolSettings) => void;

const STORAGE_KEYS = {
	WEB_SEARCH: "tools_web_search",
	IMAGE_GEN: "tools_image_gen",
	VIDEO_GEN: "tools_video_gen",
	AUDIO_GEN: "tools_audio_gen",
	PRESENTATION_GEN: "tools_presentation_gen",
	SEARCH_ENGINES: "tools_search_engines",
	CUSTOM_TOOL_IDS: "tools_custom_tool_ids",
	// Deprecated keys (for migration)
	LEGACY_SEARCH_ENGINE: "search_engine",
};

const DEFAULT_SETTINGS: ToolSettings = {
	webSearch: true,
	imageGen: true,
	videoGen: true,
	audioGen: true,
	presentationGen: true,
	searchEngines: ["duckduckgo"],
	customToolIds: [],
};

let currentSettings: ToolSettings = DEFAULT_SETTINGS;
const changeListeners: Set<SettingsChangeCallback> = new Set();

function readBooleanSetting(key: string, fallback: boolean): boolean {
	const raw = localStorage.getItem(key);
	if (raw === null) return fallback;
	return raw === "true";
}

/**
 * Initialize settings from localStorage
 * Migrate legacy search_engine setting if present
 */
export function initializeSettings(): ToolSettings {
	const settings: ToolSettings = {
		webSearch: readBooleanSetting(
			STORAGE_KEYS.WEB_SEARCH,
			DEFAULT_SETTINGS.webSearch,
		),
		imageGen: readBooleanSetting(
			STORAGE_KEYS.IMAGE_GEN,
			DEFAULT_SETTINGS.imageGen,
		),
		videoGen: readBooleanSetting(
			STORAGE_KEYS.VIDEO_GEN,
			DEFAULT_SETTINGS.videoGen,
		),
		audioGen: readBooleanSetting(
			STORAGE_KEYS.AUDIO_GEN,
			DEFAULT_SETTINGS.audioGen,
		),
		presentationGen: readBooleanSetting(STORAGE_KEYS.PRESENTATION_GEN, DEFAULT_SETTINGS.presentationGen),
		searchEngines: parseSearchEngines(),
		customToolIds: parseCustomToolIds(),
	};

	currentSettings = settings;
	return settings;
}

/**
 * Parse search engines from localStorage
 * Handles both JSON array and legacy comma-separated formats
 */
function parseSearchEngines(): string[] {
	const stored = localStorage.getItem(STORAGE_KEYS.SEARCH_ENGINES);

	if (stored) {
		try {
			const parsed = JSON.parse(stored);
			if (Array.isArray(parsed) && parsed.length > 0) {
				return parsed;
			}
		} catch {
			const engines = stored.split(",").map((e) => e.trim());
			if (engines.length > 0) return engines;
		}
	}

	// Check for legacy search_engine key
	const legacyEngine = localStorage.getItem(STORAGE_KEYS.LEGACY_SEARCH_ENGINE);
	if (legacyEngine) {
		return [legacyEngine];
	}

	return DEFAULT_SETTINGS.searchEngines;
}

function parseCustomToolIds(): string[] {
	const stored = localStorage.getItem(STORAGE_KEYS.CUSTOM_TOOL_IDS);
	if (!stored) return [];
	try {
		const parsed = JSON.parse(stored);
		if (!Array.isArray(parsed)) return [];
		return parsed
			.filter((entry): entry is string => typeof entry === "string")
			.map((entry) => entry.trim())
			.filter((entry) => entry.length > 0);
	} catch {
		return [];
	}
}

/**
 * Get current tool settings
 */
export function getSettings(): ToolSettings {
	return { ...currentSettings };
}

/**
 * Update a single tool setting
 */
export function setToolEnabled(
	tool: "webSearch" | "imageGen" | "videoGen" | "audioGen" | "presentationGen",
	enabled: boolean,
): void {
	const storageKeys: Record<string, string> = {
		webSearch: STORAGE_KEYS.WEB_SEARCH,
		imageGen: STORAGE_KEYS.IMAGE_GEN,
		videoGen: STORAGE_KEYS.VIDEO_GEN,
		audioGen: STORAGE_KEYS.AUDIO_GEN,
		presentationGen: STORAGE_KEYS.PRESENTATION_GEN,
	};

	const storageKey = storageKeys[tool];
	if (!storageKey) {
		console.warn(`Unknown tool: ${tool}`);
		return;
	}

	currentSettings[tool] = enabled;
	localStorage.setItem(storageKey, enabled ? "true" : "false");
	notifyListeners();
}

/**
 * Set search engines (can be multiple)
 */
export function setSearchEngines(engines: string[]): void {
	const validEngines = engines.filter((e) =>
		["duckduckgo", "ollama"].includes(e),
	);

	if (validEngines.length === 0) {
		console.warn(
			"No valid search engines provided",
		);
	}

	currentSettings.searchEngines = validEngines;
	localStorage.setItem(STORAGE_KEYS.SEARCH_ENGINES, JSON.stringify(validEngines));
	notifyListeners();
}

export function setCustomToolIds(toolIds: string[]): void {
	const unique = Array.from(
		new Set(
			toolIds
				.filter((entry): entry is string => typeof entry === "string")
				.map((entry) => entry.trim())
				.filter((entry) => entry.length > 0),
		),
	);
	currentSettings.customToolIds = unique;
	localStorage.setItem(STORAGE_KEYS.CUSTOM_TOOL_IDS, JSON.stringify(unique));
	notifyListeners();
}

/**
 * Update multiple settings at once
 */
export function updateSettings(partial: Partial<ToolSettings>): void {
	const newSettings = { ...currentSettings, ...partial };

	if ("webSearch" in partial) {
		currentSettings.webSearch = newSettings.webSearch;
		localStorage.setItem(
			STORAGE_KEYS.WEB_SEARCH,
			newSettings.webSearch ? "true" : "false",
		);
	}

	if ("imageGen" in partial) {
		currentSettings.imageGen = newSettings.imageGen;
		localStorage.setItem(
			STORAGE_KEYS.IMAGE_GEN,
			newSettings.imageGen ? "true" : "false",
		);
	}

	if ("videoGen" in partial) {
		currentSettings.videoGen = newSettings.videoGen;
		localStorage.setItem(
			STORAGE_KEYS.VIDEO_GEN,
			newSettings.videoGen ? "true" : "false",
		);
	}

	if ("audioGen" in partial) {
		currentSettings.audioGen = newSettings.audioGen;
		localStorage.setItem(
			STORAGE_KEYS.AUDIO_GEN,
			newSettings.audioGen ? "true" : "false",
		);
	}

	if ("presentationGen" in partial) {
		currentSettings.presentationGen = newSettings.presentationGen;
		localStorage.setItem(STORAGE_KEYS.PRESENTATION_GEN, String(newSettings.presentationGen));
	}

	if ("searchEngines" in partial && partial.searchEngines) {
		const validEngines = partial.searchEngines.filter((e) =>
			["duckduckgo", "ollama"].includes(e),
		);
		if (validEngines.length > 0) {
			currentSettings.searchEngines = validEngines;
			localStorage.setItem(
				STORAGE_KEYS.SEARCH_ENGINES,
				JSON.stringify(validEngines),
			);
		}
	}

	if ("customToolIds" in partial && Array.isArray(partial.customToolIds)) {
		const unique = Array.from(
			new Set(
				partial.customToolIds
					.filter((entry): entry is string => typeof entry === "string")
					.map((entry) => entry.trim())
					.filter((entry) => entry.length > 0),
			),
		);
		currentSettings.customToolIds = unique;
		localStorage.setItem(STORAGE_KEYS.CUSTOM_TOOL_IDS, JSON.stringify(unique));
	}

	notifyListeners();
}

/**
 * Listen for settings changes
 * Returns unsubscribe function
 */
export function onSettingsChange(
	callback: SettingsChangeCallback,
): () => void {
	changeListeners.add(callback);
	return () => {
		changeListeners.delete(callback);
	};
}

/**
 * Notify all listeners of settings changes
 */
function notifyListeners(): void {
	const settingsCopy = { ...currentSettings };
	changeListeners.forEach((callback) => {
		try {
			callback(settingsCopy);
		} catch (err) {
			console.error("Error in settings change listener:", err);
		}
	});
}

/**
 * Clear all tool settings (reset to defaults)
 */
export function resetSettings(): void {
	Object.values(STORAGE_KEYS).forEach((key) => {
		localStorage.removeItem(key);
	});
	currentSettings = { ...DEFAULT_SETTINGS };
	notifyListeners();
}

/**
 * Check if a specific search engine is enabled
 */
export function isSearchEngineEnabled(engine: string): boolean {
	return currentSettings.searchEngines.includes(engine);
}
