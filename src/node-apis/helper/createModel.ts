import { issueProxyToken } from "../auth.js";
import { is52458 } from "../utils.js";
import crypto from "crypto";
import { defaultSecure52458Fetch } from "./proxy52458Client.js";
type ParsedModelfile = {
	from?: string | undefined;
	system: string;
	template: string;
	license: string[];
	parameters: Record<string, any>;
	messages: Array<{ role: string; content: string }>;
};
function stripWrappingQuotes(value: string): string {
	if (
		(value.startsWith('"') && value.endsWith('"')) ||
		(value.startsWith("'") && value.endsWith("'"))
	) {
		return value.slice(1, -1).trim();
	}
	return value;
}

const MODELFILE_DIRECTIVE =
	/^\s*(FROM|SYSTEM|TEMPLATE|LICENSE|PARAMETER|MESSAGE|ADAPTER|RENDERER|PARSER|REQUIRES|DRAFT|CAPABILITY)(?:\s+(.*))?$/i;

function parseModelfileContent(content: string): ParsedModelfile {
	const lines = content.split(/\r?\n/);
	const parsed: ParsedModelfile = {
		system: "",
		template: "",
		license: [],
		parameters: {},
		messages: [],
	};
	// SYSTEM and TEMPLATE text without quotes may continue on the next lines.
	let open: "system" | "template" | null = null;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const match = MODELFILE_DIRECTIVE.exec(line);
		if (!match) {
			if (open && !line.trim().startsWith("#")) parsed[open] += "\n" + line;
			continue;
		}
		open = null;
		const directive = match[1]!.toUpperCase();
		let rest = match[2] ?? "";
		// The text may also start on the line below its directive.
		if (!rest.trim() && lines[i + 1]?.trim().startsWith('"""')) rest = lines[++i]!;
		let value = rest.trim();

		// """ text may span lines and hold anything, including lines that look like directives.
		const quote = value.indexOf('"""');
		if (quote !== -1) {
			const head = value.slice(0, quote);
			let text = rest.slice(rest.indexOf('"""') + 3);
			while (!text.includes('"""')) {
				if (++i >= lines.length) {
					throw new Error('The Modelfile has a """ that is never closed');
				}
				text += "\n" + lines[i];
			}
			value = head + text.slice(0, text.lastIndexOf('"""'));
		} else if (directive !== "PARAMETER" && directive !== "MESSAGE") {
			value = stripWrappingQuotes(value);
			if (directive === "SYSTEM") open = "system";
			if (directive === "TEMPLATE") open = "template";
		}

		if (directive === "FROM") {
			if (value) parsed.from = value;
		} else if (directive === "SYSTEM") {
			parsed.system = value;
		} else if (directive === "TEMPLATE") {
			parsed.template = value;
		} else if (directive === "LICENSE") {
			if (value) parsed.license.push(value);
		} else if (directive === "MESSAGE") {
			const [, role, text] = /^(\S+)\s+([\s\S]*)$/.exec(value) ?? [];
			if (role && text) {
				parsed.messages.push({ role, content: stripWrappingQuotes(text) });
			}
		} else if (directive === "PARAMETER") {
			const [, key, raw] = /^(\S+)\s+([\s\S]*)$/.exec(value) ?? [];
			if (!key || !raw) continue;
			if (key === "stop") {
				// The one parameter that may be repeated. Ollama expects a list.
				(parsed.parameters.stop ??= []).push(stripWrappingQuotes(raw));
			} else if (raw === "true" || raw === "false") {
				parsed.parameters[key] = raw === "true";
			} else {
				parsed.parameters[key] = isNaN(Number(raw)) ? stripWrappingQuotes(raw) : Number(raw);
			}
		}
	}

	parsed.system = parsed.system.trim();
	parsed.template = parsed.template.trim();
	return parsed;
}

function buildModelName(fileName: string, extensionPattern: RegExp): string {
	return fileName
		.replace(extensionPattern, "")
		.replace(/[^a-zA-Z0-9:_-]/g, "-")
		.toLowerCase();
}

function isGGUFReference(fromValue: string): boolean {
	return /\.gguf$/i.test(stripWrappingQuotes(fromValue).trim());
}

function createPayloadFromModelfile(
	modelName: string,
	parsed: ParsedModelfile,
) {
	if (!parsed.from) {
		throw new Error("Modelfile missing FROM directive");
	}

	const payload: any = {
		model: modelName,
		from: parsed.from,
		stream: false,
	};

	if (parsed.system) payload.system = parsed.system;
	if (parsed.template) payload.template = parsed.template;
	if (parsed.license.length) payload.license = parsed.license;
	if (Object.keys(parsed.parameters).length)
		payload.parameters = parsed.parameters;
	if (parsed.messages.length) payload.messages = parsed.messages;
	return payload;
}

async function ensureBlobUploaded(
	base: string,
	extraHeaders: Record<string, string>,
	buffer: Buffer,
	fetchImpl: typeof fetch,
): Promise<string> {
	const hash = crypto.createHash("sha256").update(buffer).digest("hex");
	const digest = `sha256:${hash}`;

	const headRes = await fetchImpl(`${base}/api/blobs/${digest}`, {
		method: "HEAD",
		headers: { ...extraHeaders },
	});

	if (headRes.status === 404) {
		const uploadRes = await fetchImpl(`${base}/api/blobs/${digest}`, {
			method: "POST",
			headers: {
				"Content-Type": "application/octet-stream",
				...extraHeaders,
			},
			body: new Uint8Array(buffer),
		});

		if (!uploadRes.ok) {
			const text = await uploadRes.text();
			throw new Error(`Blob upload failed: ${uploadRes.status} ${text}`);
		}
	} else if (!headRes.ok && headRes.status !== 200) {
		throw new Error(`Blob check failed: ${headRes.status}`);
	}

	return digest;
}

export async function importGGUF(
	fileName: string,
	data: Uint8Array | null,
	isModelFile: boolean,
	clientUrl?: string,
): Promise<string> {
	if (!data) throw new Error("No file data provided");

	const base = clientUrl
		? clientUrl.replace(/\/+$/, "")
		: "http://localhost:11434";

	const fetchImpl =
		clientUrl && is52458(clientUrl) ? defaultSecure52458Fetch : fetch;
	const extraHeaders: Record<string, string> =
		clientUrl && !is52458(clientUrl)
			? { Authorization: `Bearer ${await issueProxyToken()}` }
			: {};

	const safeName = fileName
		.replace(/[^a-zA-Z0-9._-]/g, "_")
		.slice(0, 20)
		.concat("-gguf72");
	const buffer = Buffer.from(data);

	try {
		if (isModelFile) {
			const parsed = parseModelfileContent(buffer.toString("utf-8"));
			if (!parsed.from) {
				throw new Error("Modelfile missing FROM directive");
			}

			if (isGGUFReference(parsed.from)) {
				throw new Error(
					"Modelfile references a .gguf file. Import the Modelfile and GGUF together.",
				);
			}

			const modelName = buildModelName(safeName, /\.modelfile$/i);
			const payload = createPayloadFromModelfile(modelName, parsed);
			console.log(payload);
			const createRes = await fetchImpl(`${base}/api/create`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					...extraHeaders,
				},
				body: JSON.stringify(payload),
			});

			if (!createRes.ok) {
				const text = await createRes.text();
				throw new Error(`Create failed: ${createRes.status} ${text}`);
			}

			return `Model '${modelName}' created from Modelfile`;
		}

		const digest = await ensureBlobUploaded(
			base,
			extraHeaders,
			buffer,
			fetchImpl,
		);
		const modelName = buildModelName(safeName, /\.gguf$/i);
		console.log(modelName, digest);
		const createRes = await fetchImpl(`${base}/api/create`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				...extraHeaders,
			},
			body: JSON.stringify({
				model: modelName,
				files: {
					[safeName]: digest,
				},
				stream: false,
			}),
		});

		if (!createRes.ok) {
			const text = await createRes.text();
			throw new Error(`GGUF create failed: ${createRes.status} ${text}`);
		}

		return `GGUF model '${modelName}' created successfully`;
	} catch (err) {
		throw err;
	}
}

export async function importGGUFMulti(
	modelfileData: Uint8Array | null,
	ggufName: string,
	ggufData: Uint8Array | null,
	clientUrl?: string,
): Promise<string> {
	if (!modelfileData) throw new Error("No Modelfile data provided");
	if (!ggufData) throw new Error("No GGUF data provided");

	const isRemote = !!clientUrl;

	const base = isRemote
		? clientUrl!.replace(/\/+$/, "")
		: "http://localhost:11434";

	const fetchImpl =
		isRemote && clientUrl && is52458(clientUrl)
			? defaultSecure52458Fetch
			: fetch;
	const extraHeaders: Record<string, string> =
		isRemote && clientUrl && !is52458(clientUrl)
			? { Authorization: `Bearer ${await issueProxyToken()}` }
			: {};

	const safeModelfileName = ggufName
		.replace(/[^a-zA-Z0-9._-]/g, "_")
		.slice(0, 20)
		.concat("-gguf72");

	const modelfileBuffer = Buffer.from(modelfileData);
	const ggufBuffer = Buffer.from(ggufData);

	const parsed = parseModelfileContent(modelfileBuffer.toString("utf-8"));

	if (!parsed.from) {
		throw new Error("Modelfile missing FROM directive");
	}

	if (!isGGUFReference(parsed.from)) {
		throw new Error("Provided Modelfile does not reference a .gguf file");
	}

	const digest = await ensureBlobUploaded(
		base,
		extraHeaders,
		ggufBuffer,
		fetchImpl,
	);

	const modelName = buildModelName(
		safeModelfileName.concat("-gguf"),
		/\.gguf$/i,
	);

	console.log(modelName, digest);

	const payload = createPayloadFromModelfile(modelName, {
		...parsed,
	});

	payload.files = {
		[modelName]: digest,
	};

	delete payload.from;

	console.log(payload);

	const createRes = await fetchImpl(`${base}/api/create`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			...extraHeaders,
		},
		body: JSON.stringify(payload),
	});

	if (!createRes.ok) {
		const text = await createRes.text();
		throw new Error(`Create failed: ${createRes.status} ${text}`);
	}

	return `Model '${modelName}' created from Modelfile + GGUF`;
}
