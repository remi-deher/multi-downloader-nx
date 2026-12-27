// Offline checks, without any account or download: npx tsx tests/reliability.ts --service crunchy
import { console } from '../modules/log';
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
	// Session: `valid` is the only token accepted by the fake server
	const session = (valid: string, refreshed: string) => {
		const sent: string[] = [];
		const cr = make(Crunchy, {
			token: { access_token: 'old', refresh_token: 'r' },
			refreshes: 0,
			req: {
				getData: async (_: string, p: any) => {
					sent.push(`${p.method ?? 'GET'} ${p.headers.Authorization} ${p.headers.UA}`);
					const ok = p.headers.Authorization === `Bearer ${valid}`;
					return { ok, res: { status: ok ? 200 : 401 } };
				}
			},
			refreshToken: async function (this: any) {
				this.refreshes++;
				this.token = { ...this.token, access_token: refreshed };
			}
		});
		return { cr, sent, run: () => cr.authGet('u', { method: 'DELETE', headers: { Authorization: 'Bearer stale', UA: 'ua' } }) };
	};
	let s = session('old', 'new');
	assert.equal((await s.run()).ok, true);
	assert.deepEqual(s.sent, ['DELETE Bearer old ua'], 'the latest token replaces the stale header');
	s = session('new', 'new');
	assert.equal((await s.run()).ok, true);
	assert.deepEqual([s.sent.length, s.cr.refreshes], [2, 1]);
	s = session('other', 'new');
	assert.equal((await s.run()).ok, false);
	assert.deepEqual([s.sent.length, s.cr.refreshes], [2, 1], 'retried only once');
	s = session('other', 'old');
	assert.equal((await s.run()).ok, false);
	assert.equal(s.sent.length, 1, 'no second request when the sign-in failed');
	const missing = (e: object, dubs: string[]) => make(Crunchy, {}).missingDubs(e, dubs);
	assert.deepEqual(missing(episode(['jpn', 'fra']), ['jpn', 'fra']), []);
	assert.deepEqual(missing(episode(['jpn']), ['jpn', 'fra']), ['fra']);
	assert.deepEqual(missing(episode(['jpn', 'fra'], ['jpn']), ['jpn', 'fra']), ['fra'], 'listed but without its version');
	assert.deepEqual(missing({ data: [{ versions: [{ audio_locale: 'fr-FR' }] }] }, ['fra']), []);
	assert.deepEqual(missing({ data: [{}] }, ['fra']), [], 'unknown versions never block');
	let requests = 0;
	const strict = make(Crunchy, { cmsToken: { cms: {} }, cfg: { bin: { ffmpeg: 'x' } }, refreshToken: async () => void requests++ });
	assert.equal(await strict.downloadMediaList(episode(['jpn']), { dubLang: ['jpn', 'fra'], requireDubs: true }), undefined);
	assert.equal(requests, 0, 'nothing is requested');
	await mux(Crunchy, 0, true);
	const at = (name: string) => command.indexOf(`${name}"`);
	assert.ok(at('v.m4s') < at('jpn.m4s') && at('jpn.m4s') < at('fra.m4s') && at('fra.m4s') < at('ad.m4s'), 'requested order, audio description last');
	assert.equal(command.split('--forced-display-flag 0').length, 2);
	assert.ok(command.indexOf('--forced-display-flag 0') > at('full.ass') && command.indexOf('--forced-display-flag 0') < at('signs.ass'));
	Helper.exec = realExec;
	Merger.checkMerger = realCheck;
	fs.rmSync(dir, { recursive: true });
	console.info('reliability: ok');
	process.exit(0);
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
