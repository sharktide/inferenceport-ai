import pptxgenModule from "pptxgenjs";
import { GenerateImage } from "./tools.js";

export const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
// The package ships CommonJS-style types for an ES module build, so TypeScript sees
// the default import as the module object. At runtime it is the class itself.
const pptxgen = pptxgenModule as unknown as typeof pptxgenModule.default;
type Obj = Record<string, unknown>;
function obj(v: unknown): Obj {
	if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Expected an object");
	return v as Obj;
}
function str(v: unknown, max = 4000): string {
	if (typeof v !== "string" || v.length > max) throw new Error("Invalid text");
	return v;
}
function color(v: unknown, fallback: string): string {
	if (v === undefined) return fallback;
	if (typeof v !== "string" || !/^#?[0-9a-f]{6}$/i.test(v)) throw new Error("Invalid RGB color");
	return v.replace(/^#/, "");
}
function num(v: unknown, min: number, max: number): number {
	if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new Error("Invalid numeric value");
	return v;
}
function list(v: unknown, max: number): unknown[] {
	if (!Array.isArray(v) || v.length > max || !v.length) throw new Error("Invalid array length");
	return v;
}

export async function generatePresentation(input: unknown, signal?: AbortSignal, allowImages = false): Promise<{ bytes: ArrayBuffer; name: string; count: number }> {
	const spec = obj(input);
	if (JSON.stringify(spec).length > 250000) throw new Error("Presentation specification too large");
	const title = str(spec.title, 150).trim();
	if (!title) throw new Error("Title is required");
	const slides = list(spec.slides, 40);
	const deck = new pptxgen();
	const standard = spec.aspect_ratio === "4:3";
	deck.layout = standard ? "LAYOUT_4X3" : "LAYOUT_WIDE";
	deck.title = title;
	const width = standard ? 10 : 13.333;
	const height = 7.5;
	const foreground = color(spec.foreground, "172033");
	const background = color(spec.background, "FFFFFF");
	const accent = color(spec.accent, "2563EB");
	const font = spec.font === undefined ? "Aptos" : str(spec.font, 80);
	let imageCount = 0;
	// Validate the complete specification before invoking any image provider.
	const pendingImages: Array<() => Promise<void>> = [];
	for (const raw of slides) {
		signal?.throwIfAborted();
		const s = obj(raw);
		const slide = deck.addSlide();
		slide.background = { color: color(s.background, background) };
		if (s.notes !== undefined) slide.addNotes(str(s.notes, 8000));
		for (const item of list(s.elements, 60)) {
			const e = obj(item);
			const x = num(e.x, 0, width), y = num(e.y, 0, height);
			const w = num(e.w, 0.05, width), h = num(e.h, 0.05, height);
			if (x + w > width + 0.001 || y + h > height + 0.001) throw new Error("Element extends outside slide");
			const pos = { x, y, w, h };
			const ink = color(e.color, foreground);
			const size = e.font_size === undefined ? 20 : num(e.font_size, 8, 100);
			switch (e.type) {
				case "text":
					slide.addText(str(e.text), { ...pos, fontFace: font, fontSize: size, color: ink, bold: e.bold === true, align: e.align === "center" ? "center" : e.align === "right" ? "right" : "left", margin: 0.05, breakLine: false, fit: "shrink" });
					break;
				case "shape":
					slide.addShape(e.shape === "ellipse" ? deck.ShapeType.ellipse : e.shape === "roundRect" ? deck.ShapeType.roundRect : deck.ShapeType.rect, { ...pos, fill: { color: color(e.fill, accent) }, line: { color: color(e.stroke, color(e.fill, accent)) } });
					break;
				case "table": {
					const rows = list(e.rows, 20).map(row => list(row, 12).map(cell => str(cell, 250)));
					if (rows.some(row => row.length !== rows[0]!.length)) throw new Error("Table rows must have equal lengths");
					slide.addTable(rows.map(row => row.map(text => ({ text }))), { ...pos, fontFace: font, fontSize: Math.min(size, 24), color: ink, border: { type: "solid", pt: 0.5, color: "CBD5E1" }, margin: 0.05, autoPage: false, rowH: h / rows.length });
					break;
				}
				case "chart": {
					const labels = list(e.labels, 30).map(label => str(label, 100));
					const series = list(e.series, 8).map(rawSeries => {
						const ser = obj(rawSeries);
						const values = list(ser.values, 30).map(v => num(v, -1e12, 1e12));
						if (values.length !== labels.length) throw new Error("Chart labels and values must match");
						return { name: str(ser.name, 100), labels, values };
					});
					const chartType = e.chart_type === "line" ? deck.ChartType.line : e.chart_type === "pie" ? deck.ChartType.pie : deck.ChartType.bar;
					slide.addChart(chartType, series, { ...pos, showLegend: series.length > 1 || e.chart_type === "pie", chartColors: [accent, "0D9488", "F59E0B", "7C3AED"], showTitle: false });
					break;
				}
				case "image": {
					if (!allowImages) throw new Error("Enable image generation to include generated imagery");
					if (++imageCount > 6) throw new Error("Maximum six generated images per presentation");
					const prompt = str(e.prompt, 1000).trim();
					if (!prompt) throw new Error("Image prompt required");
					pendingImages.push(async () => {
						signal?.throwIfAborted();
						const { dataUrl } = await GenerateImage({ prompt });
						signal?.throwIfAborted();
						if (!/^data:image\/(png|jpeg|webp);base64,/.test(dataUrl) || dataUrl.length > 12000000) throw new Error("Unsupported or oversized generated image");
						slide.addImage({ ...pos, data: dataUrl });
					});
					break;
				}
				default: throw new Error("Unsupported slide element type");
			}
		}
	}
	for (const render of pendingImages) await render();
	signal?.throwIfAborted();
	const output = await deck.write({ outputType: "arraybuffer", compression: true });
	if (!(output instanceof ArrayBuffer)) throw new Error("Unexpected presentation output");
	const safeName = title.replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 80) || "presentation";
	return { bytes: output, name: safeName + ".pptx", count: slides.length };
}
