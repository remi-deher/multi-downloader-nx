// Offline checks, without any account or download: npx tsx tests/reliability.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Crunchy from '../crunchy';
import ADN from '../adn';
import Merger from '../modules/module.merger';
import Helper from '../modules/module.helper';
import * as langsData from '../modules/module.langsData';

const lang = (code: string) => langsData.languages.find((l) => l.code === code)!;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-reliability-'));
const input = (name: string) => {
	const file = path.join(dir, name);
	fs.writeFileSync(file, 'track');
	return file;
};
const episode = (codes: string[], versions = codes) => ({
	data: codes.map((c) => ({ mediaId: 'X', playback: 'x', lang: lang(c), versions: versions.map((v) => ({ audio_locale: lang(v).cr_locale })) }))
});
const make = (Service: any, fields: object) => Object.assign(Object.create(Service.prototype), { cfg: { bin: {}, dir: { fonts: dir, content: dir } } }, fields);

(async () => {
	const realExec = Helper.exec;
	const realCheck = Merger.checkMerger;
	Merger.checkMerger = () => ({ MKVmerge: 'mkvmerge' }) as any;
	let command = '';
	const mux = async (Service: any, code: number, writes: boolean) => {
		const output = path.join(dir, `out-${Math.random()}`);
		Helper.exec = ((_: string, __: string, args: string) => {
			command = args;
			if (writes) fs.writeFileSync(`${output}.mkv`, 'video');
			return code ? { isOk: false, err: Object.assign(new Error('mux'), { code }) } : { isOk: true };
		}) as any;
		const tracks = ['v.m4s', 'fra.m4s', 'ad.m4s', 'jpn.m4s', 'full.ass', 'signs.ass'].map(input);
		const data = [
			{ type: 'Video', lang: lang('jpn'), path: tracks[0] },
			{ type: 'Audio', lang: lang('fra'), path: tracks[1] },
			{ type: 'Audio', lang: lang('fra'), path: tracks[2], description: true },
			{ type: 'Audio', lang: lang('jpn'), path: tracks[3] },
			{ type: 'Subtitle', language: lang('fra'), path: tracks[4], file: 'full.ass', cc: false, signs: false, fonts: [] },
			{ type: 'Subtitle', language: lang('fra'), path: tracks[5], file: 'signs.ass', cc: false, signs: true, fonts: [] }
		];
		const options = { output, dubLang: ['jpn', 'fra'], defaultAudio: lang('jpn'), defaultSub: lang('fra'), ffmpegOptions: [], mkvmergeOptions: [], ccTag: 'CC' };
		const ok = await make(Service, {}).muxStreams(data, options);
		return { ok, kept: tracks.every((t) => fs.existsSync(t)) };
	};

	for (const Service of [Crunchy, ADN]) {
		assert.deepEqual(await mux(Service, 0, true), { ok: true, kept: false });
		assert.deepEqual(await mux(Service, 1, true), { ok: true, kept: false }, 'mkvmerge warnings are accepted');
		assert.deepEqual(await mux(Service, 2, true), { ok: false, kept: true }, 'a failed mux keeps the tracks');
		assert.deepEqual(await mux(Service, 0, false), { ok: false, kept: true }, 'no file is a failure');
	}
	const media = { downloadMediaList: async () => ({ data: [], fileName: 'x', error: false }), muxStreams: async () => false };
	assert.equal(await make(Crunchy, media).downloadEpisode({}, {}), false);
	assert.equal((await make(ADN, { ...media, downloadEpisode: media.downloadMediaList }).getEpisode({}, {})).isOk, false);
	Helper.exec = realExec;
	Merger.checkMerger = realCheck;
	fs.rmSync(dir, { recursive: true });
	console.info('reliability: ok');
	process.exit(0);
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
