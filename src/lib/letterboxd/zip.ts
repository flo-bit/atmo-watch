/** Minimal ZIP reader for Letterboxd exports: stored and deflated entries, no ZIP64. */

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

export class ZipError extends Error {}

async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([bytes as BlobPart])
		.stream()
		.pipeThrough(new DecompressionStream('deflate-raw'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Reads the text files in a ZIP archive, keyed by their path inside it. */
export async function readZipTextFiles(
	data: ArrayBuffer | Uint8Array,
	wanted: (name: string) => boolean = () => true
): Promise<Map<string, string>> {
	const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

	let eocd = -1;
	for (
		let offset = bytes.length - 22;
		offset >= Math.max(0, bytes.length - 22 - 0xffff);
		offset--
	) {
		if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
			eocd = offset;
			break;
		}
	}
	if (eocd < 0) throw new ZipError('Not a zip file');

	const count = view.getUint16(eocd + 10, true);
	let offset = view.getUint32(eocd + 16, true);
	const decoder = new TextDecoder();
	const files = new Map<string, string>();

	for (let index = 0; index < count; index++) {
		if (offset + 46 > bytes.length || view.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
			throw new ZipError('Damaged zip file');
		}
		const method = view.getUint16(offset + 10, true);
		const compressedSize = view.getUint32(offset + 20, true);
		const nameLength = view.getUint16(offset + 28, true);
		const extraLength = view.getUint16(offset + 30, true);
		const commentLength = view.getUint16(offset + 32, true);
		const localOffset = view.getUint32(offset + 42, true);
		const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
		offset += 46 + nameLength + extraLength + commentLength;

		if (name.endsWith('/') || !wanted(name)) continue;
		if (view.getUint32(localOffset, true) !== LOCAL_SIGNATURE)
			throw new ZipError('Damaged zip file');
		const start =
			localOffset +
			30 +
			view.getUint16(localOffset + 26, true) +
			view.getUint16(localOffset + 28, true);
		const raw = bytes.subarray(start, start + compressedSize);

		let content: Uint8Array;
		if (method === 0) content = raw;
		else if (method === 8) content = await inflateRaw(raw);
		else throw new ZipError(`Unsupported compression in ${name}`);

		files.set(name, decoder.decode(content).replace(/^\uFEFF/, ''));
	}

	return files;
}
