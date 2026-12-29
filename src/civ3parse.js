// Reads a Civilization III Conquests / Complete SAV file and extracts per-city data for the player.
// Layouts follow OpenCiv3's QueryCiv3 (MIT) and c3sat (MIT); the growth rule was read from the GOG Civ3Conquests.exe.
// Every structural assumption is checked; failures are reported in result.diag instead of producing wrong numbers.
const Civ3Parse = (() => {
	const td = new TextDecoder ('latin1');

	function readAscii (b, off, len) {
		let end = off;
		while (end < off + len && end < b.length && b[end] !== 0) end++;
		return td.decode (b.subarray (off, end));
	}
	const isHeaderChar = (c) => (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 32;
	const isHeaderAt = (b, off) => off + 4 <= b.length && isHeaderChar (b[off]) && isHeaderChar (b[off + 1]) && isHeaderChar (b[off + 2]) && isHeaderChar (b[off + 3]);
	const tag = (s) => [...s].map ((c) => c.charCodeAt (0));
	function findAll (b, s, from = 0, to = b.length) {
		const t = tag (s), out = [];
		for (let i = from; i + 4 <= to; i++)
			if (b[i] === t[0] && b[i + 1] === t[1] && b[i + 2] === t[2] && b[i + 3] === t[3]) out.push (i);
		return out;
	}

	// A scenario (BIQ) section: 4-char name, entry count, then entries that each start with their own byte length.
	// Accepted only if the entries end exactly where another section header begins.
	function readBiqSection (b, name, from, to, diag) {
		for (const off of findAll (b, name, from, to)) {
			const count = new DataView (b.buffer, b.byteOffset + off + 4, 4).getInt32 (0, true);
			if (count <= 0 || count > 4096) continue;
			let p = off + 8, entries = [], ok = true;
			for (let k = 0; k < count; k++) {
				if (p + 4 > b.length) { ok = false; break; }
				const len = new DataView (b.buffer, b.byteOffset + p, 4).getInt32 (0, true);
				if (len <= 0 || len > 100000 || p + 4 + len > b.length) { ok = false; break; }
				entries.push (p);
				p += 4 + len;
			}
			if (ok && isHeaderAt (b, p)) {
				diag.push (`${name}: ${count} entries at byte ${off}`);
				return entries;
			}
		}
		diag.push (`${name}: not found (names for that kind of thing will show as numbers)`);
		return null;
	}


	// Rules (BIQ data): from conquests.biq, or embedded in a save that uses custom rules. Offsets were verified against
	// the default Conquests rules (83 buildings, 8 governments, 32 civilizations).
	function readRules (b, from, to, diag) {
		const dv = new DataView (b.buffer, b.byteOffset, b.byteLength);
		const i32 = (o) => dv.getInt32 (o, true);
		const sec = (name) => readBiqSection (b, name, from, to, diag);
		const bldg = sec ('BLDG'), tech = sec ('TECH'), terr = sec ('TERR'), good = sec ('GOOD'), prto = sec ('PRTO'), rule = sec ('RULE'), govt = sec ('GOVT'), diff = sec ('DIFF'),
		      wsiz = sec ('WSIZ'), race = sec ('RACE'), ctzn = sec ('CTZN');
		if (! bldg || ! govt || ! diff || ! wsiz) return null;
		const game = sec ('GAME');
		const r = {
			buildings: bldg.map ((e) => ({
				name: readAscii (b, e + 68, 32), cost: i32 (e + 148), upkeep: i32 (e + 172), requires: i32 (e + 144),
				center: (b[e + 236] & 1) !== 0, reducesCorruption: (b[e + 237] & 1) !== 0, forbiddenPalace: ((b[e + 244] >> 5) & 1) !== 0,
				government: i32 (e + 212), // required government (-1: any)
				science50: ((b[e + 236] >> 2) & 1) !== 0, luxury50: ((b[e + 236] >> 3) & 1) !== 0, gold50: ((b[e + 236] >> 4) & 1) !== 0,
				doublesScience: ((b[e + 248] >> 4) & 1) !== 0, capitalization: ((b[e + 238] >> 3) & 1) !== 0,
				// Size caps (OpenCiv3 QueryCiv3 Bldg.cs): Aqueduct-type buildings allow size level 2, Hospital-type level 3
				allowsSize2: ((b[e + 237] >> 3) & 1) !== 0, allowsSize3: ((b[e + 237] >> 4) & 1) !== 0,
				// Placement (same source): must be near water / a river, or coastal
				spaceshipPart: i32 (e + 216) >= 0, requiredAdvance: i32 (e + 220),
				nearWater: ((b[e + 237] >> 6) & 1) !== 0, nearRiver: ((b[e + 237] >> 7) & 1) !== 0, coastal: (b[e + 240] & 1) !== 0,
				wonder: (b[e + 240] & 0b1100) !== 0,
				// +1 food / shield / commerce on water tiles of a large water body (Harbor, Offshore Platform, Commercial Dock)
				// Tourist attraction (+248 bit 17): commerce once the building is over 1000 years old
				touristAttraction: ((b[e + 250] >> 1) & 1) !== 0,
				// Trade routes: a harbour (+236 bit 20), an airport (bit 21); safe sea travel (+248 bit 0, the Great Lighthouse)
				waterTrade: ((b[e + 238] >> 4) & 1) !== 0, airTrade: ((b[e + 238] >> 5) & 1) !== 0, seaWonder: (b[e + 248] & 1) !== 0,
				// War weariness (GOG 0x4BD780): +236 bit 22 removes size/4 faces in its city (Police Station); wonder flag
				// +248 bit 11 removes 1 face in every city of its owner (Universal Suffrage)
				reducesWarWeariness: ((b[e + 238] >> 6) & 1) !== 0, warWearinessWonder: ((b[e + 249] >> 3) & 1) !== 0,
				// Production (+208, quarters: Factory 2 = +50%), power plant (+237 bit 5: counts only with its required
				// building, and only the best one), made obsolete by (+224, a tech)
				// Mood (GOG 0x4BD420): content faces in every city of the owner / in its city, unhappy faces in the same way;
				// doubles the faces of a building (-1: none); +240 bit 2 great wonder, bit 4 'every city' means the other
				// cities with one on the same continent; +237 bit 2 more luxury steps per resource (Marketplace)
				contentAll: i32 (e + 176), contentHere: i32 (e + 180), unhappyAll: i32 (e + 184), unhappyHere: i32 (e + 188),
				doublesMood: i32 (e + 132), greatWonder: (b[e + 240] & 4) !== 0, continentOnly: (b[e + 240] & 16) !== 0,
				luxuryTrade: ((b[e + 237] >> 2) & 1) !== 0,
				production: i32 (e + 208), powerPlant: ((b[e + 237] >> 5) & 1) !== 0, obsoleteBy: i32 (e + 224),
				foodWater: (b[e + 239] & 1) !== 0, shieldsWater: ((b[e + 238] >> 7) & 1) !== 0, commerceWater: ((b[e + 239] >> 1) & 1) !== 0 })),
			// TERR: name after a bitmap of possible resources (one bit each, rounded up to bytes)
			terrains: terr ? terr.map ((e) => readAscii (b, e + 8 + Math.ceil (i32 (e + 4) / 8), 32)) : [],
			// Yields (OpenCiv3 Terr.cs): after the name and civilopedia entry
			terrainYields: terr ? terr.map ((e) => { const t = e + 8 + Math.ceil (i32 (e + 4) / 8);
				return { irrigation: i32 (t + 64), mining: i32 (t + 68), road: i32 (t + 72), food: i32 (t + 84), shields: i32 (t + 88), commerce: i32 (t + 92) }; }) : [],
			// Resources (OpenCiv3 Good.cs): prerequisite tech and the yield they add
			// +60 class: 0 bonus, 1 luxury, 2 strategic
			goods: good ? good.map ((e) => ({ name: readAscii (b, e + 4, 24), type: i32 (e + 60), prereq: i32 (e + 76), food: i32 (e + 80), shields: i32 (e + 84), commerce: i32 (e + 88) })) : [],
			// Citizen types: 0 the laborer, the others specialists. +104 required tech (-1: none), what one makes a turn (+108
			// luxury, +112 science, +116 gold; +120 less corruption and waste, +124 shields for buildings)
			citizens: ctzn ? ctzn.map ((e) => ({ name: readAscii (b, e + 8, 32), plural: readAscii (b, e + 72, 32), prereq: i32 (e + 104),
				luxury: i32 (e + 108), science: i32 (e + 112), gold: i32 (e + 116), police: i32 (e + 120), shields: i32 (e + 124) })) : [],
			// TECH +72 era, +88..+100 prerequisites (-1: none), +104 flags (0x80000: cannot be traded; 0x40000: doubles the
			// work rate of workers, C3X ATF_Doubles_Work_Rate_Of_Workers; default rules: Replaceable Parts)
			techs: tech ? tech.map ((e) => ({ name: readAscii (b, e + 4, 32), cost: i32 (e + 68), era: i32 (e + 72),
				prereqs: [0, 1, 2, 3].map ((j) => i32 (e + 88 + 4 * j)).filter ((x) => x >= 0), noTrade: (i32 (e + 104) & 0x80000) !== 0,
				// Trade by sea: routes over Sea and over Ocean tiles
				seaTrade: (i32 (e + 104) & 0x2000) !== 0, oceanTrade: (i32 (e + 104) & 0x4000) !== 0,
				doublesWorkRate: (i32 (e + 104) & 0x40000) !== 0 })) : [],
			// +208: the unit needs support (C3X UnitType.requires_support)
			units: prto ? prto.map ((e) => ({ name: readAscii (b, e + 8, 32), cost: i32 (e + 84), requiresSupport: i32 (e + 208) !== 0,
				defence: i32 (e + 88), attack: i32 (e + 96), bombard: i32 (e + 72),
				// +120 upgrades to (may be another civilization's unique unit: the chain continues from it)
				upgradeTo: i32 (e + 120),
				// C3X UnitType: +104 population cost, +116 required advance (-1: none), +124..+132 required resources (-1: none),
				// +144 civilizations that can build it (bit = RACE index), +156 class (0 land, 1 sea, 2 air)
				popCost: i32 (e + 104), advReq: i32 (e + 116), resReq: [0, 1, 2].map ((j) => i32 (e + 124 + 4 * j)).filter ((x) => x >= 0),
				availableTo: i32 (e + 144) >>> 0, unitClass: i32 (e + 156),
				// +176 worker actions: road, mine or irrigate (0x4 | 0x20 | 0x40) make a worker; its work rate is the float 12
				// bytes before the record's end (after the variable-length lists; Worker 1.0 in the default rules)
				worker: (i32 (e + 176) & 0x64) !== 0, workRate: new DataView (b.buffer, b.byteOffset + e + 4 + i32 (e) - 12, 4).getFloat32 (0, true) })) : [],
			// OpenCiv3 Govt.cs: +12 buildings need maintenance, +20 tile penalty (-1 on a yield above 2), +24 trade bonus
			// (+1 commerce on a tile with commerce). +396 is the number of governments, followed by 3 ints per government, so
			// the fields after that table move with the count; q is the record as if it had the default 8 governments
			// (null when the record doesn't reach those fields).
			governments: govt.map ((e) => { const q = e + 12 * (govt.length - 8), full = i32 (e + 396) === govt.length && q + 564 <= e + 4 + i32 (e);
				const f = (o) => full ? i32 (q + o) : undefined; return { name: readAscii (b, e + 28, 64), corruption: i32 (e + 380), maintenance: i32 (e + 12) !== 0,
				tilePenalty: i32 (e + 20) !== 0, tradeBonus: i32 (e + 24) !== 0,
				// Unit support: free units (-1: no unit costs), free units per town / city / metropolis, gold per further unit
				freeUnits: f (540), freePerSize: [f (544), f (548), f (552)], unitCost: f (556),
				// War weariness level (+560): 0 none, 1 low, 2 high
				warWeariness: f (560) ?? 0,
				// Military units in a city that each make one unhappy citizen content (memory +428)
				policeLimit: f (508) ?? 0 }; }),
			// +92 / +96: free units for an AI player, and more per city (GOG 0x55D310)
			difficulties: diff.map ((e) => ({ name: readAscii (b, e + 4, 64), contentCitizens: i32 (e + 68), costFactor: i32 (e + 104),
				aiFreeUnits: i32 (e + 92), aiFreeUnitsPerCity: i32 (e + 96), flipUnitWeight: i32 (e + 120), optimalPercent: i32 (e + 108), corruptionPercent: i32 (e + 116) })),
			worldSizes: wsiz.map ((e) => ({ optimalCities: i32 (e + 4), techRate: i32 (e + 8) })),
			civs: [], maxTown: 6, maxCity: 12,
			calendar: game ? calendarOf (b, game[0]) : null
		};
		if (rule) {
			const t = i32 (rule[0] + 288), c = i32 (rule[0] + 292);
			if (t > 0 && c > t && c < 1000) { r.maxTown = t; r.maxCity = c; }
			// Mood: turns of unhappiness per drafted / hurried citizen, luxury a face costs
			r.mood = { draftTurns: i32 (rule[0] + 164), luxuryPerFace: i32 (rule[0] + 176), hurryTurns: i32 (rule[0] + 248) };
			// Research (OpenCiv3 Rule.cs): after the spaceship parts (one int each) and the culture level names (64 bytes each)
			const cult = rule[0] + 264 + 4 * i32 (rule[0] + 100), after = cult + 4 + 64 * i32 (cult);
			if (after > cult && after + 24 <= rule[0] + 4 + i32 (rule[0])) r.research = { futureCost: i32 (after + 8), maxTurns: i32 (after + 16), minTurns: i32 (after + 20) };
		}
		if (race) for (const e of race) {
			// City and great-leader name lists, and 4 eras x 520 bytes of artwork paths, come before the fixed fields
			const n = i32 (e + 4), m = i32 (e + 8 + 24 * n), shift = 24 * n + 32 * m;
			const traits = b[e + 272 + 2080 + shift];
			// OpenCiv3 Race.cs, after the 4 eras of art: culture group, aggression (-2..2), shunned and favorite government
			r.civs.push ({ noun: readAscii (b, e + 180 + shift, 40), commercial: (traits & 2) !== 0, industrious: (traits & 32) !== 0,
			               agricultural: (traits & 64) !== 0, seafaring: (traits & 128) !== 0,
			               cultureGroup: i32 (e + 2300 + shift), aggression: i32 (e + 2312 + shift),
			               shunnedGov: i32 (e + 2320 + shift), favoriteGov: i32 (e + 2324 + shift) });
		}
		return r;
	}

	// Calendar (BIQ GAME, OpenCiv3 Game.cs): base time unit (0 years), start year, then 7 periods: turns, and time units per
	// turn. After the 4th int comes one int per playable civilization.
	function calendarOf (b, e) {
		const dv = new DataView (b.buffer, b.byteOffset, b.byteLength), i32 = (o) => dv.getInt32 (o, true);
		const n = i32 (e + 12), g = (n > 0 && n < 64 ? 4 * n : 0), f = (k) => i32 (e + k + g);
		return { unit: f (40), start: f (52), turns: [0, 1, 2, 3, 4, 5, 6].map ((j) => f (64 + 4 * j)), perTurn: [0, 1, 2, 3, 4, 5, 6].map ((j) => f (92 + 4 * j)) };
	}
	function yearAt (cal, turn) {
		let y = cal.start, t = turn;
		for (let j = 0; j < 7 && t > 0; j++) { const k = Math.min (t, cal.turns[j]); y += k * cal.perTurn[j]; t -= k; }
		return y;
	}
	// Tourist attraction commerce by age in years (GOG 0x4B0710)
	const touristCommerce = (age) => age <= 1000 ? 0 : age < 1500 ? 2 : age < 1750 ? 4 : age < 1875 ? 6 : age < 2000 ? 8 : age < 2250 ? 10 : age < 2500 ? 12 : 14;

	function parseRulesFile (fileBytes) {
		const diag = [];
		let b = fileBytes;
		if (readAscii (b, 0, 3) !== 'BIC') {
			const r = Blast.decompress (b);
			if (r.err !== 0 && r.err !== 2) return { diag: ['Not a readable .biq file'], rules: null };
			b = r.data;
		}
		if (readAscii (b, 0, 3) !== 'BIC') return { diag: ['Not a Civ3 rules (.biq) file'], rules: null };
		const rules = readRules (b, 0, b.length, diag);
		if (rules) diag.push (`Rules: ${rules.buildings.length} buildings, ${rules.units.length} units, ${rules.governments.length} governments`);
		return { diag, rules };
	}

	// Corruption and waste, transcribed from the game (GOG Civ3Conquests.exe): City_compute_corrupted_yield 0x4B1190,
	// Leader_get_optimal_city_number 0x5676C0, the distance function 0x4378D0. Integer steps truncate toward zero as in
	// the exe. Matches the game exactly in every city of the save it was checked on (corruption and waste).
	// Not in the save, so assumed: the city is connected to the capital by trade (otherwise distance x 5/4), and no
	// police-type specialists (they subtract their corruption value).
	const tdiv = (a, b) => Math.trunc (a / b);

	// War weariness in one city (GOG 0x4BD780, 0x4BD6D0). level: the government's (0 none, 1 low, 2 high); points: yours
	// toward each enemy you are at war with. Each enemy counts alone: above 30 / 60 / 120 points it adds a quarter / half /
	// all of the base (size, or size / 2 rounded down for low). Police Station-type buildings remove size / 4 each, a
	// Universal Suffrage-type wonder 1, and the total stops at the size. An enemy with negative points (it declared war on
	// you) gives size / 4 content instead, again at most the size.
	function warWearinessCity (level, points, size, police = 0, suffrage = 0) {
		let unhappy = 0, bonus = 0;
		for (const v of points) {
			if (v < 0) bonus += tdiv (size, 4);
			if (! level) continue;
			const base = level === 2 ? size : tdiv (size, 2);
			unhappy += v > 120 ? 2 * base : v > 60 ? base : v > 30 ? tdiv (base, 2) : 0;
		}
		unhappy = Math.min (size, Math.max (0, unhappy - police * tdiv (size, 4) - suffrage));
		return { unhappy, bonus: Math.min (size, bonus) };
	}
	// Luxury steps by the number of luxury resources, with a Marketplace-type building (GOG table 0x665868)
	const LUXURY_STEPS = [0, 1, 2, 4, 6, 9, 12, 16, 20, 24, 28, 32];
	// Turns C content steps and L luxury steps into moods (GOG 0x4BCFF0). born: the citizens content by difficulty. A
	// content step turns 1 unhappy citizen content. Luxury steps make the content citizens happy first (1 step each), then
	// the unhappy ones (2 steps each); an odd last step makes 1 unhappy citizen content. Negative steps go the other way.
	function moodsOf (working, born, C, L) {
		const m = [0, Math.min (born, working), Math.max (0, working - born)]; // happy, content, unhappy
		const move = (k, from, to) => { const n = Math.min (k, m[from]); m[from] -= n; m[to] += n; return n; };
		const luxury = (k, from, to) => { const a = move (k, 1, to), h = move (tdiv (k - a, 2), from, to); if (k > a + 2 * h) move (1, from, 1); };
		if (L >= 0 && C <= 0) { if (L > -C) { L += C; C = 0; } else { C += L; L = 0; } luxury (L, 2, 0); move (-C, 0, 1); }
		else if (L <= 0 && C >= 0) { if (C > -L) { C += L; L = 0; } else { L += C; C = 0; } luxury (-L, 0, 2); move (C, 2, 1); }
		else if (L > 0) { move (C, 2, 1); luxury (L, 2, 0); }
		else { move (-C, 0, 1); luxury (-L, 0, 2); }
		return { happy: m[0], content: m[1], unhappy: m[2] };
	}
	// police: what police-type specialists take off (the city's own unless given)
	function corruptedYield (m, city, ni, Y, isWaste, police = city.police || 0) {
		const none = { lost: 0, D: 0, rankNum: 0, nopt: 1, NiTotal: ni, capLost: 0, sum: 0, scaled: 0, d: 0, from: null, R: 0, Rp: 0, whole: false };
		if (Y <= 0) return none;
		if (m.govLevel === 4 || (isWaste && city.disorder)) return { ...none, lost: Y, capLost: Y, whole: true }; // Anarchy; disorder wastes all shields
		let Ni = ni + (city.isCapital ? 10 : 0);                  // the capital counts as 10 Courthouses
		let nopt = m.nopt + tdiv (m.ocn * Ni, 4);                  // each Courthouse / Police Station: + OCN/4 for this city
		if (isWaste && city.celebrating) nopt += tdiv (m.ocn, 4);
		let d = city.capitalDistance, from = null; // from: the Forbidden Palace city, when it is the closer palace
		for (const f of m.fpCities) { if (f === city) Ni += 7; const x = m.dist (city, f); if (x < d) { d = x; from = f; } } // a Forbidden Palace city: 7 more
		let D = [tdiv (3 * d, 4), d, d, tdiv (3 * d, 2), m.maxD, tdiv (m.maxD, 4)][m.govLevel];
		D = m.maxD < 2 ? 2 : Math.max (2, Math.min (D, m.maxD));
		if (isWaste && city.celebrating) D = tdiv (D + 1, 2);
		for (let k = 0; k < Ni; k++) D = tdiv (D + 1, 2);       // halved per Courthouse etc., rounding up
		const R = m.govLevel === 5 ? tdiv (m.cityCount, 2) : city.rank;
		const Rp = R >= nopt ? 2 * R - nopt : R;
		const rankNum = tdiv (Rp * Y + 1, 2);
		const v = tdiv (m.maxD * rankNum + D * Y * nopt + tdiv (m.maxD * nopt, 2), m.maxD * nopt); // rank + distance, rounded
		const scaled = tdiv (v * m.corruptionPct, 100) - police;
		const capLost = tdiv (Math.max (0, 9 - Ni) * Y, 10);     // at most 90%, -10% per Courthouse etc., rounded down
		return { lost: Math.max (0, Math.min (scaled, capLost)), D, rankNum, nopt, NiTotal: Ni, capLost, sum: v, scaled, d, from, R, Rp, whole: false };
	}
	// The parts as shares of the city's yield, for display: distance, rank, cap; share = what is lost
	function corruptionParts (m, city, ni, isWaste, Y) {
		const x = corruptedYield (m, city, ni, Y, isWaste);
		if (Y <= 0) return { dist: 0, rank: 0, cap: 0, share: 0 };
		return { dist: x.D / m.maxD, rank: x.rankNum / (Y * x.nopt), cap: Math.max (0, 9 - x.NiTotal) / 10, share: x.lost / Y };
	}

	// options.player: which human player to read (hot-seat games have several); default the lowest-numbered human
	function parse (fileBytes, loadedRules, options = {}) {
		const diag = [], result = { diag, cities: [], ok: false };
		let b = fileBytes;
		const magic = readAscii (b, 0, 4);
		if (magic === 'CIV3') diag.push (`File is not compressed (${b.length} bytes)`);
		else {
			const r = Blast.decompress (b);
			if (r.err !== 0 && r.err !== 2) { diag.push (`Decompression failed (error ${r.err}); is this a Civ3 SAV file?`); return result; }
			b = r.data;
			diag.push (`Decompressed ${fileBytes.length} -> ${b.length} bytes${r.err === 2 ? ' (stream ended without end marker)' : ''}`);
		}
		if (readAscii (b, 0, 4) !== 'CIV3') { diag.push ('Not a Civ3 save: missing "CIV3" header'); return result; }
		const dv = new DataView (b.buffer, b.byteOffset, b.byteLength);
		const i32 = (o) => dv.getInt32 (o, true), i16 = (o) => dv.getInt16 (o, true), u8 = (o) => b[o];

		// Embedded scenario data starts at byte 562; its length is stored at byte 38
		const BIQ_START = 562;
		let biqLen = i32 (38), biqEnd = BIQ_START + biqLen;
		if (biqLen <= 0 || biqEnd > b.length) { diag.push (`Scenario length at byte 38 looks wrong (${biqLen}); searching instead`); biqEnd = -1; }
		else diag.push (`Embedded scenario data: bytes ${BIQ_START}-${biqEnd}`);

		const gameOffs = findAll (b, 'GAME');
		let gameOff = biqEnd > 0 ? gameOffs.find ((o) => o >= biqEnd) : undefined;
		if (gameOff === undefined) gameOff = gameOffs.length >= 2 ? gameOffs[1] : gameOffs[0];
		if (gameOff === undefined) { diag.push ('GAME section not found'); return result; }
		if (biqEnd < 0) biqEnd = gameOff;
		const scenarioTo = biqEnd;

		let rules = readRules (b, BIQ_START, scenarioTo, []);
		result.rulesFromSave = !! rules;
		if (rules) diag.push ('Rules: from the save (custom rules)');
		else if (loadedRules) { rules = loadedRules; diag.push ('Rules: from the loaded conquests.biq'); }
		else diag.push ('Rules: not loaded. Load conquests.biq to see building and unit names and the Courthouse what-if');
		result.rules = rules;
		const buildingName = (id) => (rules && rules.buildings[id]) ? rules.buildings[id].name : `Building #${id}`;
		const buildingCost = (id) => (rules && rules.buildings[id]) ? rules.buildings[id].cost * 10 : null; // stored in tens of shields
		const unitName = (id) => (rules && rules.units[id]) ? rules.units[id].name : `Unit #${id}`;
		const unitCost = (id) => (rules && rules.units[id]) ? rules.units[id].cost : null;
		const maxTown = rules ? rules.maxTown : 6, maxCity = rules ? rules.maxCity : 12;
		diag.push (`Town up to size ${maxTown}, city up to ${maxCity}`);

		// Game state
		const humanBits = i32 (gameOff + 80) >>> 0, flags5 = u8 (gameOff + 17);
		const accelerated = (flags5 & 2) !== 0, cultureFlips = (flags5 & 128) !== 0;
		let player = -1;
		const humans = []; for (let c = 1; c < 32; c++) if (humanBits & (1 << c)) humans.push (c);
		player = humans.includes (options.player) ? options.player : (humans[0] ?? -1);
		// Each human's civilization, for the player choice (LEAD +8 player, +12 race)
		result.humans = humans.map ((id) => {
			const o = findAll (b, 'LEAD', gameOff).find ((x) => i32 (x + 4) > 4300 && i32 (x + 8) === id);
			const race = o === undefined ? -1 : i32 (o + 12);
			return { id, name: (rules && rules.civs[race] && rules.civs[race].noun) || `Player ${id}` };
		});
		result.turn = i32 (gameOff + 64);
		result.difficultyId = i32 (gameOff + 24);
		result.numberOfCities = i32 (gameOff + 36);
		result.player = player;
		result.accelerated = accelerated;
		// The current year: from the save's own scenario calendar, else the rules file's (years only)
		{
			const sg = readBiqSection (b, 'GAME', BIQ_START, scenarioTo, []);
			const cal = sg ? calendarOf (b, sg[0]) : (rules && rules.calendar);
			result.year = cal && cal.unit === 0 ? yearAt (cal, result.turn) : null;
		}
		result.cultureFlips = cultureFlips;
		diag.push (`GAME at byte ${gameOff}: turn ${result.turn}, ${result.numberOfCities} cities in the world, human player ${player}${humans.length > 1 ? ` (hot-seat: humans ${humans.join (', ')})` : ''}${accelerated ? ', accelerated production' : ''}`);
		if (player < 0) { diag.push ('No human player found'); return result; }

		// Known techs (layout from OpenCiv3 QueryCiv3 Sav.cs): after the 856-byte Conquests GAME block come one int per
		// continent, then one int per tech whose bit k means player k knows it. Checked below against what cities build.
		result.knownTechs = null;
		const continents = i32 (gameOff + 300), techStart = gameOff + 856 + 4 * continents;
		if (rules && rules.techs.length && continents >= 0 && continents < 1000 && techStart + 4 * rules.techs.length <= b.length) {
			result.knownTechs = new Set ();
			rules.techs.forEach ((t, k) => { if ((i32 (techStart + 4 * k) >>> player) & 1) result.knownTechs.add (k); });
		}
		const knownOf = {};
		const knownBy = (p) => {
			if (! result.knownTechs) return null;
			if (! knownOf[p]) { knownOf[p] = new Set (); rules.techs.forEach ((t, k) => { if ((i32 (techStart + 4 * k) >>> p) & 1) knownOf[p].add (k); }); }
			return knownOf[p];
		};
		// A building made obsolete by a tech its owner knows has no effect (GOG City_recompute_production 0x4B05D0; for
		// commerce bonuses and corruption reducers: every city of a custom-rules save fits only this way)
		const obsoleteFor = (bd, known) => !! bd && bd.obsoleteBy >= 0 && !! known && known.has (bd.obsoleteBy);

		// The player's civilization. Citizens' nationality is a civilization number (an index into the RACE list), not a
		// player number, so this is what "foreign" is measured against. Each LEAD record holds player number and civ.
		let playerRace = -1, capitalId = -1, government = -1;
		for (const off of findAll (b, 'LEAD', gameOff)) {
			if (i32 (off + 8) !== player) continue;
			const r = i32 (off + 12);
			if (r >= 0 && r < 256) {
				playerRace = r; capitalId = i32 (off + 24); government = i32 (off + 140);
				result.rates = { luxury: i32 (off + 400), science: i32 (off + 404), tax: i32 (off + 408) }; // tenths
				break;
			}
		}
		result.government = government;

		// World map: size and wrapping, for distances
		let world = null;
		for (const off of findAll (b, 'WRLD', gameOff)) {
			if (i32 (off + 4) !== 2) continue; // the first of the three WRLD blocks has length 2
			const w = i32 (off + 42), h = i32 (off + 22);
			if (w > 0 && h > 0 && w < 1000 && h < 1000) { world = { width: w, height: h, wrapX: (b[off + 178] & 1) !== 0, wrapY: (b[off + 178] & 2) !== 0, sizeId: i32 (off + 238), seed: i32 (off + 174) }; break; }
		}
		result.world = world;
		diag.push (world ? `Map ${world.width} x ${world.height}${world.wrapX ? ', wraps east-west' : ''}${world.wrapY ? ', wraps north-south' : ''}, world size #${world.sizeId}` : 'World map size not found');
		diag.push (playerRace >= 0 ? `Your civilization is number ${playerRace}` : 'Your civilization was not found in the LEAD records; guessing it from your citizens');

		// Shield multiplier in quarters (GOG City_recompute_production 0x4B05D0): 4 + the Production of every building in the
		// city + the best power plant whose required building (Factory) is there; a building made obsolete by a known tech
		// counts nothing. Shields = (raw - waste) x multiplier / 4, rounded down.
		// known: the owner's known techs (default: yours)
		result.shieldMult = (set, known = result.knownTechs) => {
			let base = 4, best = 0;
			if (! rules || ! set) return base;
			for (const k of set) {
				const bd = rules.buildings[k];
				if (! bd || ! bd.production) continue;
				if (bd.obsoleteBy >= 0 && known && known.has (bd.obsoleteBy)) continue;
				if (bd.powerPlant) { if (bd.requires < 0 || set.has (bd.requires)) best = Math.max (best, bd.production); }
				else base += bd.production;
			}
			return base + best;
		};
		// The buildings that make up that multiplier (the best power plant only), for explanations
		result.shieldMultNames = (set) => {
			const names = []; let best = null;
			if (! rules || ! set) return names;
			for (const k of set) {
				const bd = rules.buildings[k];
				if (! bd || ! bd.production) continue;
				if (bd.obsoleteBy >= 0 && result.knownTechs && result.knownTechs.has (bd.obsoleteBy)) continue;
				if (bd.powerPlant) { if ((bd.requires < 0 || set.has (bd.requires)) && (! best || bd.production > best.production)) best = bd; }
				else names.push (bd.name);
			}
			if (best) names.push (best.name);
			return names;
		};

		// Cities: a "CITY" header with length 136 starts a real city record (other CITY headers are something else)
		const CITY_FIXED = 556, CTZN_SIZE = 308;
		let found = 0, rejected = 0;
		const civTotals = {}; // owner -> totals of all its cities
		for (const off of findAll (b, 'CITY', gameOff)) {
			if (i32 (off + 4) !== 136) continue;
			if (off + CITY_FIXED > b.length) { rejected++; continue; }
			const count = i32 (off + 552), specialistsPopd = i32 (off + 548);
			if (count < 0 || count > 255 || off + CITY_FIXED + count * CTZN_SIZE > b.length) { rejected++; continue; }
			let citizensOk = true;
			const moods = [0, 0, 0, 0, 0], nationalities = {}, specialistTypes = {}, flaggedNat = {};
			for (let k = 0; k < count; k++) {
				const c = off + CITY_FIXED + k * CTZN_SIZE;
				if (readAscii (b, c, 4) !== 'CTZN') { citizensOk = false; break; }
				const type = i32 (c + 272);
				if (type >= 0 && type <= 4) moods[type]++;
				if (type === 4) { const st = i32 (c + 292); specialistTypes[st] = (specialistTypes[st] || 0) + 1; }
				const nat = i32 (c + 296);
				nationalities[nat] = (nationalities[nat] || 0) + 1;
				if (b[c + 8]) flaggedNat[nat] = (flaggedNat[nat] || 0) + 1; // memory Citizen +32: counts twice for a culture flip
			}
			if (! citizensOk) { rejected++; continue; }
			// Current buildings: the BITM bitmap after the building history (BINF), one bit per building type
			const binf = off + CITY_FIXED + count * CTZN_SIZE;
			let buildings = null;
			if (readAscii (b, binf, 4) === 'BINF') {
				const bcount = i32 (binf + 8), bitm = binf + 12 + bcount * 12;
				if (bcount >= 0 && bcount < 1024 && readAscii (b, bitm, 4) === 'BITM') {
					buildings = new Set ();
					for (let k = 0; k < Math.min (256, bcount); k++) if ((b[bitm + 8 + (k >> 3)] >> (k & 7)) & 1) buildings.add (k);
				}
			}
			found++;
			const owner = u8 (off + 16);
			// Tourist attractions: commerce from wonders over 1000 years old (GOG 0x4B0710), by the year in the city's building
			// history (BINF entry: year, builder, culture). The game adds it to the tiles' commerce before corruption.
			let tourist = 0;
			if (buildings && rules && result.year !== null) {
				const now = result.year === 0 ? 1 : result.year;
				for (const k of buildings) if (rules.buildings[k] && rules.buildings[k].touristAttraction) tourist += touristCommerce (now - i32 (binf + 12 + 12 * k));
			}
			// Totals per civilization (every owner), for the History comparison. Same fields as the player's cities;
			// specialists' output added as in the player's totals. A city counts as checked when its commerce split,
			// shields and food add up.
			{
				const t = civTotals[owner] || (civTotals[owner] = { cities: 0, citizens: 0, commerce: 0, corruption: 0, shields: 0, waste: 0,
					gold: 0, science: 0, luxury: 0, upkeep: 0, culture: 0, foodSurplus: 0, checked: 0 });
				const gold = i32 (off + 524), sci = i32 (off + 520), lux = i32 (off + 516), sh = i32 (off + 364), wa = i32 (off + 496), net = i32 (off + 504);
				t.cities++; t.citizens += count; t.commerce += i32 (off + 368) + tourist; t.corruption += i32 (off + 500); t.shields += sh; t.waste += wa;
				t.gold += gold + i32 (off + 536); t.science += sci + i32 (off + 532); t.luxury += lux + i32 (off + 528);
				t.upkeep += i32 (off + 20); t.culture += i32 (off + 220); t.foodSurplus += Math.max (0, net);
				const netSh = Math.floor (Math.max (0, sh - wa) * result.shieldMult (buildings, knownBy (owner)) / 4);
				if (gold + sci + lux === i32 (off + 512) && netSh === i32 (off + 508) && i32 (off + 360) - i32 (off + 492) === net) t.checked++;
			}
			if (owner !== player) continue;

			const flags0 = u8 (off + 24);
			const city = {
				id: i32 (off + 8), x: i16 (off + 12), y: i16 (off + 14), owner,
				name: readAscii (b, off + 392, 24),
				size: count,
				happy: moods[0], content: moods[1], unhappy: moods[2], resisters: moods[3], specialists: moods[4],
				specialistTypes, // citizen type id -> count (1 entertainer, 2 tax collector, 3 scientist, ... in the default rules)
				entertainers: specialistTypes[1] || 0, taxmen: specialistTypes[2] || 0, scientists: specialistTypes[3] || 0,
				specialistOutput: { luxury: i32 (off + 528), science: i32 (off + 532), gold: i32 (off + 536) }, // kept apart from the city's figures
				nationalities, flaggedNat,
				// Culture each civilization accumulated in the city while it owned it (CITY +224 + 4k; memory City +320):
				// the owner's grows by the culture per turn (+220) each turn (GOG City_update_culture 0x4B2680)
				cultureBy: Array.from ({ length: 32 }, (_, k) => i32 (off + 224 + 4 * k)),
				flipImmunity: i32 (off + 64), // turns without culture flips (memory City +88)
				disorder: (flags0 & 1) !== 0, celebrating: (flags0 & 2) !== 0,
				storedFood: i32 (off + 40),
				foodTiles: i32 (off + 360), foodEaten: i32 (off + 492), foodNet: i32 (off + 504),
				shields: i32 (off + 364), waste: i32 (off + 496), shieldsStored: i32 (off + 44),
				commerce: i32 (off + 368) + tourist, tileCommerce: i32 (off + 368), touristCommerce: tourist, corruption: i32 (off + 500),
				luxury: i32 (off + 516), science: i32 (off + 520), gold: i32 (off + 524),
				upkeep: i32 (off + 20), culture: i32 (off + 220), pollution: i32 (off + 48),
				buildType: i32 (off + 56), buildId: i32 (off + 52),
				buildings,
				// Share of each unhappiness cause in %, rounded down (memory City +0xCC..+0xD4, written by GOG
				// City_recompute_happiness 0x4BCFF0); all 0 when the city has no unhappy citizen. +1 base (working citizens
				// past the difficulty's content number), +2 war weariness, +3..+8 other causes
				unhappyCauses: Array.from (b.subarray (off + 152, off + 161)),
				// Resources the city reaches from its civ's own sources, one bit per GOOD (imports not included)
				resources: i32 (off + 132) >>> 0,
				raw: { offset: off, specialistsPopd, finalTotal: i32 (off + 512), netShields: i32 (off + 508) }
			};

			// Turns to grow: the city screen's rule (food box = 2 x 10 x (size class + 1) for a human player,
			// halved with accelerated production)
			const sizeClass = city.size > maxCity ? 2 : (city.size > maxTown ? 1 : 0);
			const factor = accelerated ? 5 : 10;
			city.foodBox = 2 * factor * (sizeClass + 1);
			if (city.foodNet <= 0) city.grow = null;
			else {
				const needed = city.foodBox - city.storedFood;
				if (needed <= 0) city.grow = (city.size === maxTown || city.size === maxCity) ? 'max' : 1;
				else city.grow = Math.ceil (needed / city.foodNet);
			}

			// Production
			if (city.buildType === 1) { city.buildName = buildingName (city.buildId); city.buildCost = buildingCost (city.buildId); }
			else if (city.buildType === 2) { city.buildName = unitName (city.buildId); city.buildCost = unitCost (city.buildId); }
			else { city.buildName = city.buildType === 0 ? 'Wealth' : '?'; city.buildCost = null; }
			city.production = Math.floor (Math.max (0, city.shields - city.waste) * result.shieldMult (city.buildings) / 4);
			const netShields = city.production;
			if (city.buildCost && netShields > 0) {
				const cost = accelerated ? Math.ceil (city.buildCost / 2) : city.buildCost;
				city.buildTurns = Math.max (1, Math.ceil ((cost - city.shieldsStored) / netShields));
			} else city.buildTurns = null;

			result.cities.push (city);
		}
		// Foreign citizens: anyone whose nationality isn't the player's civilization. If the civilization wasn't found,
		// use the nationality most common across all the player's cities.
		if (playerRace < 0) {
			const totals = {};
			for (const c of result.cities) for (const [n, k] of Object.entries (c.nationalities)) totals[n] = (totals[n] || 0) + k;
			const best = Object.entries (totals).sort ((a, b) => b[1] - a[1])[0];
			playerRace = best ? +best[0] : -1;
			diag.push (`Guessed civilization number ${playerRace} (most common nationality in your cities)`);
		}
		for (const c of result.cities) c.foreign = c.size - (c.nationalities[playerRace] || 0);
		result.playerRace = playerRace;

		const tourists = result.cities.filter ((c) => c.touristCommerce);
		diag.push (`Year ${result.year === null ? '?' : (result.year < 0 ? -result.year + ' BC' : result.year + ' AD')}; tourist attractions: ` +
		           (tourists.length ? tourists.map ((c) => `${c.name} +${c.touristCommerce} commerce`).join (', ') : 'none'));

		// Commerce replay, verified on a real save (your slider + 4 sample cities, then all cities): commerce left after
		// corruption is split by the slider (luxury and science rounded to the nearest coin, gold gets the rest), then each
		// share is multiplied by its buildings' bonuses added together (+50% each, +100% for research-doubling wonders),
		// rounded down. Specialists' output is kept separately and isn't part of these figures.
		result.econ = null;
		if (rules && result.rates) {
			const R = result.rates;
			const bonus = (set) => {
				let sci = 1, gold = 1, lux = 1;
				for (const k of set) {
					const bd = rules.buildings[k]; if (! bd || obsoleteFor (bd, result.knownTechs)) continue;
					if (bd.science50) sci += 0.5; if (bd.doublesScience) sci += 1;
					if (bd.gold50) gold += 0.5; if (bd.luxury50) lux += 0.5;
				}
				return { sci, gold, lux };
			};
			// rates: a slider in tenths ({ luxury, science, tax }); the save's slider when not given
			const replay = (net, set, rates = R) => {
				// The game's split (GOG City_recompute_commerce 0x4B07C0): luxury and science rounded (halves up), luxury cut if
				// the two exceed the net, gold gets the rest
				const sci = tdiv (net * rates.science + 5, 10);
				let lux = tdiv (net * rates.luxury + 5, 10);
				if (lux + sci > net) lux = net - sci;
				const gold = net - lux - sci;
				const m = bonus (set);
				return { gold: Math.floor (gold * m.gold + 1e-9), science: Math.floor (sci * m.sci + 1e-9), luxury: Math.floor (lux * m.lux + 1e-9) };
			};
			// Each city: find the commerce that reproduces the game's own gold/science/luxury (the capital, for one, gets
			// commerce that isn't in its city record), and keep any remainder (like Wealth's gold) as a fixed offset.
			let exact = 0;
			for (const c of result.cities) {
				if (! c.buildings) continue;
				const net = c.commerce - c.corruption;
				let best = null;
				for (let n = Math.max (0, net - 5); n <= net + 60; n++) {
					const o = replay (n, c.buildings);
					const err = Math.abs (o.gold - c.gold) + Math.abs (o.science - c.science) + Math.abs (o.luxury - c.luxury) + (n === net ? 0 : 0.5);
					if (! best || err < best.err) best = { n, err, o };
				}
				c.econ = { net: best.n, extraCommerce: best.n - net,
				           offset: { gold: c.gold - best.o.gold, science: c.science - best.o.science, luxury: c.luxury - best.o.luxury } };
				c.econ.exact = c.econ.offset.gold === 0 && c.econ.offset.science === 0 && c.econ.offset.luxury === 0 && c.econ.extraCommerce === 0;
				if (c.econ.exact) exact++;
			}
			result.econ = { replay, bonus };
			const unusual = result.cities.filter ((c) => c.econ && ! c.econ.exact);
			diag.push (`Slider: ${R.science * 10}% science, ${R.tax * 10}% gold, ${R.luxury * 10}% luxury. Gold/science/luxury reproduced exactly in ${exact} of ${result.cities.length} cities` +
			           (unusual.length ? `; calibrated individually: ${unusual.map ((c) => c.name + (c.econ.extraCommerce ? ` (+${c.econ.extraCommerce} commerce)` : '') + (c.econ.offset.gold ? ` (${c.econ.offset.gold > 0 ? '+' : ''}${c.econ.offset.gold} gold${c.buildName === 'Wealth' ? ' from Wealth' : ''})` : '')).join (', ')}` : ''));
		}

		// Self-checks, verified on real saves: gold + luxury + science = the city's final commerce total, and
		// (gross shields - waste) x the production multiplier = the production at CITY +508 (checked with Factory and
		// Factory + Coal Plant: 5/5 cities of the 1140 AD save). If these fail, the field positions don't fit this file.
		const okCommerce = result.cities.filter ((c) => c.gold + c.luxury + c.science === c.raw.finalTotal).length;
		const okShields = result.cities.filter ((c) => Math.floor ((c.shields - c.waste) * result.shieldMult (new Set (c.buildings)) / 4) === c.raw.netShields).length;
		diag.push (`Field checks: commerce split adds up in ${okCommerce}/${result.cities.length} cities, shields add up in ${okShields}/${result.cities.length}`);
		result.fieldsOk = okCommerce === result.cities.length && okShields === result.cities.length;

		// Corruption model, for the Courthouse / Police Station what-if
		result.model = null;
		if (rules && world && capitalId >= 0) {
			// The game's distance: wrapped |dx|, |dy|; max - ((dx + dy)/2 - min + 1)/2
			const dist = (a, c) => {
				let dx = Math.abs (a.x - c.x), dy = Math.abs (a.y - c.y);
				if (world.wrapX && dx > tdiv (world.width, 2)) dx = world.width - dx;
				if (world.wrapY && dy > tdiv (world.height, 2)) dy = world.height - dy;
				const hi = Math.max (dx, dy), lo = Math.min (dx, dy);
				return hi - tdiv (tdiv (dx + dy, 2) - lo + 1, 2);
			};
			const capital = result.cities.find ((c) => c.id === capitalId);
			const reducing = rules.buildings.map ((x, k) => x.reducesCorruption && ! obsoleteFor (x, result.knownTechs) ? k : -1).filter ((k) => k >= 0);
			// Forbidden Palace-type wonders count only under their required government (exe 0x55AA10 and 0x4B139A: BLDG +212
			// is the owner's government or -1): the Secret Police HQ does nothing outside Communism
			const fpLike = rules.buildings.map ((x, k) => x.forbiddenPalace && (x.government === -1 || x.government === government) ? k : -1).filter ((k) => k >= 0);
			const has = (c, k) => c.buildings && c.buildings.has (k);
			const civ = rules.civs[playerRace];
			const diffRow = rules.difficulties[result.difficultyId], gov = rules.governments[government];
			const sizeRow = rules.worldSizes[world.sizeId];
			if (capital && diffRow && gov && sizeRow) {
				for (const c of result.cities) c.capitalDistance = dist (c, capital);
				// Rank: your other cities closer to the capital (equal distance: lower city id first; the game breaks such ties
				// with fields not read here)
				for (const c of result.cities)
					c.rank = result.cities.filter ((o) => o !== c && (o.capitalDistance < c.capitalDistance || (o.capitalDistance === c.capitalDistance && o.id < c.id))).length;
				const ocn = sizeRow.optimalCities, lvl = gov.corruption;
				const palaceWonders = result.cities.reduce ((n, c) => n + fpLike.filter ((k) => has (c, k)).length, 0);
				const commercial = civ ? civ.commercial : false;
				// Leader_get_optimal_city_number for a human player, at a government's corruption level
				const fpNow = result.cities.filter ((c) => fpLike.some ((k) => has (c, k)));
				// wonders / fps: the Forbidden Palace-type wonders and their cities (default: the save's)
				const modelAt = (lvl, wonders = palaceWonders, fps = fpNow) => {
					let nopt = ocn + tdiv (wonders * ocn * 3, lvl === 5 ? 1 : 8);
					if (commercial) nopt += tdiv (ocn, 4);
					nopt += [tdiv (ocn, 8), tdiv (ocn, 8), tdiv (ocn, 16), 0, 0, 2 * ocn][lvl] || 0;
					nopt = tdiv (nopt * diffRow.optimalPercent, 100);
					return { maxD: tdiv (world.width + world.height, 4), ocn, nopt, govLevel: lvl, cityCount: result.cities.length,
					         commercial, palaceWonders: wonders, corruptionPct: diffRow.corruptionPercent ?? 100, dist, fpCities: fps };
				};
				// Forbidden Palace sites under government g: corruption and waste of all your cities, at their current yields,
				// with no Forbidden Palace-type wonder and with one in each city other than the capital
				const fpSites = (g) => {
					const l = rules.governments[g].corruption;
					const sum = (mm) => result.cities.reduce ((a, c) => {
						const ni = c.reducers.length;
						a.corruption += corruptedYield (mm, c, ni, c.commerce, false).lost; a.waste += corruptedYield (mm, c, ni, c.shields, true).lost;
						return a;
					}, { corruption: 0, waste: 0 });
					return { none: sum (modelAt (l, 0, [])), built: fpNow.slice (),
					         sites: result.cities.filter ((c) => c !== capital).map ((c) => ({ city: c, ...sum (modelAt (l, 1, [c])) })) };
				};
				const m = modelAt (lvl), byLevel = {};
				const mAt = (g) => { const l = rules.governments[g].corruption; return byLevel[l] || (byLevel[l] = modelAt (l)); };
								for (const c of result.cities) {
					c.isCapital = c === capital;
					c.palaceWondersHere = fpLike.filter ((k) => has (c, k)).length;
					c.reducers = reducing.filter ((k) => has (c, k));
				}
				let match = 0, checked = 0;
				for (const c of result.cities) {
					const ni = c.reducers.length;
					c.police = Object.entries (c.specialistTypes).reduce ((a, [t, n]) => a + n * ((rules.citizens[t] || {}).police || 0), 0);
					checked++;
					if (corruptedYield (m, c, ni, c.commerce, false).lost === c.corruption && corruptedYield (m, c, ni, c.shields, true).lost === c.waste) match++;
					else c.modelOff = true;
				}
				result.model = { m, reducing, match, checked, fpSites,
				                 lostFor: (c, ni, forWaste) => corruptedYield (m, c, ni, forWaste ? c.shields : c.commerce, forWaste).lost,
				                 // Coins or shields lost from yield Y under government g (an index into the rules' governments)
				                 lostAt: (c, ni, forWaste, Y, g, police) => corruptedYield (mAt (g), c, ni, Y, forWaste, police).lost,
				                 // Every step of it, for the hover text
				                 explain: (c, ni, forWaste, Y, g, police) => ({ ...corruptedYield (mAt (g), c, ni, Y, forWaste, police), maxD: m.maxD, level: mAt (g).govLevel, pct: m.corruptionPct }),
				                 partsFor: (c, ni, forWaste) => corruptionParts (m, c, ni, forWaste, forWaste ? c.shields : c.commerce) };
				diag.push (`Corruption model (the game's own rule): ${gov.name} (${['minimal', 'nuisance', 'problematic', 'rampant', 'catastrophic', 'communal'][gov.corruption] || '?'}), ` +
				           `${diffRow.name}, ${civ ? civ.noun : '?'}${m.commercial ? ' (Commercial)' : ''}, optimal cities ${m.ocn} -> ${m.nopt} for you, ` +
				           `${m.palaceWonders} Forbidden Palace-type wonder(s)`);
				diag.push (`Corruption model matches the game exactly in ${match} of ${checked} cities` + (match === checked ? '' : ' (cities that don\'t match are marked ~: not connected to the capital, or police specialists)'));
			} else diag.push ('Corruption model: missing capital, difficulty, government or world size');
		}

		// Map tiles (layout from OpenCiv3 QueryCiv3 Tile.cs): one 212-byte record per tile (four headers, the first with
		// length 36), row by row, half the columns per row (x + y is even). Checked: each city's tile holds the city's id.
		// Fresh water: a river on the city tile, or a lake next to it (a water body of at most 20 tiles; the size limit is
		// an assumption, the save tested had only one-tile lakes). Coastal: any water next to the city.
		result.tiles = false;
		let mapTiles = null; // the map's helpers, for the trade routes
		if (world && rules && rules.terrains.length) {
			const water = new Set (rules.terrains.map ((n, k) => /coast|sea|ocean/i.test (n) ? k : -1).filter ((k) => k >= 0));
			const first = findAll (b, 'TILE', gameOff).find ((o) => i32 (o + 4) === 36);
			const W = world.width, H = world.height, count = W * H / 2;
			if (first !== undefined && first + 212 * count <= b.length) {
				const tile = (x, y) => { x = ((x % W) + W) % W; if (world.wrapY) y = ((y % H) + H) % H; return y < 0 || y >= H ? -1 : first + 212 * (y * (W / 2) + (x >> 1)); };
				// A tile's offset from a city, the short way round the map
				const fromCity = (c, o) => { const k = (o - first) / 212, y = Math.floor (k / (W / 2)), x = 2 * (k % (W / 2)) + (y & 1);
					const near = (d, n, wrap) => wrap && Math.abs (d) > n / 2 ? d - Math.sign (d) * n : d;
					return { dx: near (x - c.x, W, true), dy: near (y - c.y, H, world.wrapY) }; };
				const terrain = (o) => b[o + 57] & 15, isWater = (o) => water.has (terrain (o)), bodyOf = (o) => i16 (o + 34);
				const matched = result.cities.filter ((c) => { const o = tile (c.x, c.y); return o >= 0 && i16 (o + 30) === c.id; }).length;
				if (matched === result.cities.length) {
					const bodySize = {};
					for (let k = 0; k < count; k++) { const o = first + 212 * k; if (isWater (o)) bodySize[bodyOf (o)] = (bodySize[bodyOf (o)] || 0) + 1; }
					const around = [[2, 0], [-2, 0], [0, 2], [0, -2], [1, 1], [1, -1], [-1, 1], [-1, -1]];
					for (const c of result.cities) {
						const near = around.map (([dx, dy]) => tile (c.x + dx, c.y + dy)).filter ((o) => o >= 0 && isWater (o));
						c.coastal = near.length > 0;
						c.river = b[tile (c.x, c.y) + 8] !== 0;
						c.lake = near.some ((o) => bodySize[bodyOf (o)] <= 20);
						// Ships need water of more than 20 tiles next to the city (GOG City_can_build_unit 0x4C05BB)
						c.sea = near.some ((o) => bodySize[bodyOf (o)] > 20);
						c.freshWater = c.river || c.lake;
					}
					result.tiles = true;
					mapTiles = { tile, terrain, isWater, first, count, around, W };
					result.tileOwnerAt = (x, y) => { const o = tile (x, y); return o < 0 ? -1 : b[o + 9]; }; // TILE +9: territory owner
					// Sources per civ: resource tiles in its territory (TILE +12 GOOD, +9 owner) connected to one of its cities.
					// The game keeps per civ and resource a byte of spare sources (sources − 1; its readers add 1); an AI sells a
					// resource only when it is above 0 (exe 0x55EAE0, Leader +5656). A tile counts only when connected: the game
					// keeps per tile and civ the connected city (Tile +110 connected_city_ids, −1: none; Trade_Net_recompute_resources
					// 0x57E450), not in the save. Here: a chain of tiles with a road (TILE +52 bit 0; rivers don't connect, exe
					// 0x5DA060) from the resource tile to a city of the owner; harbours and airports aren't followed.
					const cols = W / 2, linked = (o) => (b[o + 52] & 1) !== 0;
					const reach = {}; // owner -> Set of tile offsets connected to its cities
					const connectedFor = (own) => {
						if (reach[own]) return reach[own];
						const seen = new Set (), queue = [];
						for (let k = 0; k < count; k++) { const o = first + 212 * k; if (i16 (o + 30) >= 0 && b[o + 9] === own) { seen.add (o); queue.push (k); } }
						while (queue.length) {
							const k = queue.pop (), y = Math.floor (k / cols), x = 2 * (k % cols) + (y & 1);
							for (const [dx, dy] of around) {
								const o = tile (x + dx, y + dy);
								if (o < 0 || seen.has (o) || ! linked (o)) continue;
								seen.add (o); queue.push ((o - first) / 212);
							}
						}
						return (reach[own] = seen);
					};
					result.resourceTiles = {};
					for (let k = 0; k < count; k++) {
						const o = first + 212 * k, g = i32 (o + 12), own = b[o + 9];
						if (g < 0 || own <= 0 || ! connectedFor (own).has (o)) continue;
						const m = result.resourceTiles[own] = result.resourceTiles[own] || {}; m[g] = (m[g] || 0) + 1;
					}

					// Worked tiles and their yields under every government, transcribed from the game (GOG
					// Map_calc_food_yield_at 0x5D7180, Map_calc_shield_yield_at 0x5D75F0, Map_calc_commerce_yield_at 0x5D7AD0).
					// A tile is worked by the city whose id is at tile +104 (OpenCiv3 CityIDOfCitizen); the city tile is one of
					// them. Checked on a save: the sums reproduce every city's food, shields and commerce from tiles. Not on that
					// save, so not checked: pollution (-1 on each yield), Commercial and Seafaring city tiles. Railroad (TILE +52
					// bit 1): +1 shield on a mined tile, +1 food on an irrigated one (checked: 21/21 cities of the 1140 AD save;
					// the exe also asks for a tech, known wherever railroads exist; the order against the Despotism penalty isn't
					// checked). Not transcribed: farmland, Golden Age (+1), Colossus-type wonders; a city that has them won't
					// reproduce, and Diagnostics names it.
					const ty = rules.terrainYields, goods = rules.goods, civ = rules.civs[playerRace] || {};
					if (ty.length && rules.governments.every ((g) => g.tilePenalty !== undefined)) {
						const worked = {};
						for (let k = 0; k < count; k++) { const o = first + 212 * k, id = i16 (o + 104); if (id >= 0) (worked[id] = worked[id] || []).push (o); }
						const CITY_FOOD = 2; // the game reads a global (0x9C72B4); 2 reproduces the default rules
						const flagCount = (c, f) => { let n = 0; for (const k of c.buildings || []) if (rules.buildings[k] && rules.buildings[k][f]) n++; return n; };
						const bigSeaNear = (c) => around.some (([dx, dy]) => { const o = tile (c.x + dx, c.y + dy); return o >= 0 && isWater (o) && bodySize[bodyOf (o)] > 20; });
						const yieldOf = (c, o, g) => {
							const t = b[o + 57] >> 4, T = ty[t] || { irrigation: 0, mining: 0, road: 0, food: 0, shields: 0, commerce: 0 }, f2 = b[o + 52];
							const road = f2 & 1, rail = f2 & 2, mine = f2 & 4, irrigated = f2 & 8, polluted = f2 & 64, river = b[o + 8] !== 0;
							const water = isWater (o), bigWater = water && bodySize[bodyOf (o)] > 20, isCity = i16 (o + 30) === c.id;
							const res = i32 (o + 12), gd = res >= 0 ? goods[res] : null;
							const gOk = gd && (gd.prereq < 0 || (result.knownTechs && result.knownTechs.has (gd.prereq)));
							const cls = c.size > maxCity ? 2 : (c.size > maxTown ? 1 : 0);
							let food = T.food; if (food > 0 && polluted) food--;
							if (irrigated || isCity) { food += T.irrigation; if (t === 0 && civ.agricultural) food++; } // a city tile counts as irrigated
							if (irrigated && rail) food++; // railroad on an irrigated tile
							if (gOk) food += gd.food;
							if (water) food += bigWater ? flagCount (c, 'foodWater') : 1; // +1 on a lake (20 tiles or fewer)
							if (isCity) food = CITY_FOOD + (civ.agricultural ? 1 : 0);
							if (g.tilePenalty && ! (civ.agricultural && isCity && c.freshWater) && food > 2) food--;
							let sh = T.shields; if (sh > 0 && polluted) sh--;
							if (mine) sh += T.mining;
							if (mine && rail) sh++; // railroad on a mined tile
							if (gOk) sh += gd.shields;
							if (t === 2 && (b[o + 62] & 1)) sh++; // grassland bonus shield
							if (bigWater) sh += flagCount (c, 'shieldsWater');
							if (isCity) { sh += cls === 1 ? 1 : (cls === 2 ? (civ.industrious ? 3 : 2) : 0); if (sh < 1) sh = 1; }
							if (g.tilePenalty && sh > 2) sh--;
							let com = T.commerce; if (com > 0 && polluted) com--;
							if (road || isCity) com += T.road;
							if (gOk) com += gd.commerce;
							if (river) com++;
							if (bigWater) com += flagCount (c, 'commerceWater');
							if (isCity) {
								com += cls === 1 ? (civ.commercial ? 3 : 1) : (cls === 2 ? (civ.commercial ? 5 : 2) : 0);
								com = Math.max (com, c.id === capitalId ? 4 : 1);
								if (civ.seafaring && bigSeaNear (c)) com++;
							}
							if (g.tradeBonus && com > 0) com++;
							if (g.tilePenalty && com > 2) com--;
							return { food: Math.max (0, food), shields: Math.max (0, sh), commerce: Math.max (0, com) };
						};
						let ok = 0;
						const off = [];
						for (const c of result.cities) {
							const tiles = worked[c.id] || [];
							c.tileYields = rules.governments.map ((g) => tiles.reduce ((a, o) => { const y = yieldOf (c, o, g); return { food: a.food + y.food, shields: a.shields + y.shields, commerce: a.commerce + y.commerce }; }, { food: 0, shields: 0, commerce: 0 }));
							// Each worked tile but the city's own (no citizen works that): where it is and its yields per government
							c.workedTiles = tiles.filter ((o) => i16 (o + 30) !== c.id).map ((o) => ({ ...fromCity (c, o), terrain: rules.terrains[b[o + 57] >> 4] || '?', yields: rules.governments.map ((g) => yieldOf (c, o, g)) }));
							const now = c.tileYields[government];
							c.tilesOk = !! now && now.food === c.foodTiles && now.shields === c.shields && now.commerce === c.tileCommerce;
							// Worked land tiles with neither irrigation nor a mine (TILE +52 bits 3 and 2) where the terrain gains from
							// one of them. Irrigation also needs a water source, which isn't checked.
							c.unimproved = tiles.filter ((o) => {
								if (isWater (o) || i16 (o + 30) === c.id || (b[o + 52] & 12)) return false;
								const T = ty[b[o + 57] >> 4]; return !! T && (T.irrigation > 0 || T.mining > 0);
							}).map ((o) => rules.terrains[b[o + 57] >> 4] || '?');
							if (c.tilesOk) ok++; else off.push (c.name);
						}
						result.tileYields = true;
						diag.push (`Tile yields (the game's rule): worked tiles reproduce food, shields and commerce in ${ok}/${result.cities.length} cities` + (off.length ? `; not in ${off.join (', ')}` : ''));
					}
					diag.push (`Map tiles: city tiles match ${matched}/${result.cities.length}; ${result.cities.filter ((c) => c.coastal).length} coastal cities, ` +
					           `fresh water: ${result.cities.filter ((c) => c.river).length} by a river, ${result.cities.filter ((c) => c.lake && ! c.river).length} by a lake`);
				} else diag.push (`Map tiles: city tiles match only ${matched}/${result.cities.length}; not used`);
			} else diag.push ('Map tiles: not found');
		}

		// Size limits: a town at the town limit needs an Aqueduct-type building, a city at the city limit a Hospital-type
		// building. Cities above the town limit without an Aqueduct exist (fresh water, which the save doesn't show), so a
		// missing building alone isn't proof: growth is blocked for certain only when the food box is full at the limit.
		// atSizeLimit: at a limit without the building (with map tiles: and, at the town limit, without fresh water).
		const size2 = rules ? rules.buildings.map ((x, k) => x.allowsSize2 ? k : -1).filter ((k) => k >= 0) : [];
		const size3 = rules ? rules.buildings.map ((x, k) => x.allowsSize3 ? k : -1).filter ((k) => k >= 0) : [];
		if (rules) diag.push (`Size caps: towns grow past ${maxTown} with ${size2.map ((k) => rules.buildings[k].name).join (' / ') || '(none found)'}, ` +
		                      `cities past ${maxCity} with ${size3.map ((k) => rules.buildings[k].name).join (' / ') || '(none found)'}`);
		for (const c of result.cities) {
			if (rules && c.buildings) {
				if (c.size === maxTown) c.atSizeLimit = ! size2.some ((k) => c.buildings.has (k)) && ! c.freshWater;
				else if (c.size === maxCity) c.atSizeLimit = ! size3.some ((k) => c.buildings.has (k));
				else c.atSizeLimit = false;
			} else c.atSizeLimit = c.grow === 'max';
			c.growthBlocked = c.atSizeLimit && c.grow === 'max';
		}
		result.sizeCaps = { maxTown, maxCity, size2, size3 };

		// Other players (LEAD records: C3X Civ3Conquests.h Leader struct, save offset = memory offset - 20, and OpenCiv3
		// Lead.cs). Checked: every player's city count matches its CITY records; your culture last turn equals the sum of
		// your cities' culture. Each LEAD is followed by its CULT record (total culture, culture last turn).
		// The AI's attitude toward you isn't stored: the game works it out when you open diplomacy.
		result.players = [];
		const leads = findAll (b, 'LEAD', gameOff).filter ((o) => i32 (o + 4) > 4300 && o + 4500 <= b.length);
		const culs = findAll (b, 'CULT', gameOff);
		const mine = leads.find ((o) => i32 (o + 8) === player);
		if (mine && rules) {
			const remaining = i32 (gameOff + 84) >>> 0;
			let cityOk = 0;
			const owners = {};
			// Per owner: the resources its cities reach (CITY +132, one bit per GOOD; the civ's own sources, imports not
			// included: checked, France lacks the Gems and Silks it gets from you)
			// and the figures of its net gold per turn: gold with tax collectors, building upkeep (+20), cities by size class
			const resMask = {}, cityGold = {}, upkeep = {}, sizeClasses = {};
			for (const off of findAll (b, 'CITY', gameOff)) if (i32 (off + 4) === 136) {
				const o = u8 (off + 16), size = i32 (off + 552);
				owners[o] = (owners[o] || 0) + 1;
				resMask[o] = (resMask[o] || 0) | i32 (off + 132);
				cityGold[o] = (cityGold[o] || 0) + i32 (off + 524) + i32 (off + 536);
				upkeep[o] = (upkeep[o] || 0) + i32 (off + 20);
				(sizeClasses[o] = sizeClasses[o] || [0, 0, 0])[size > rules.maxCity ? 2 : size > rules.maxTown ? 1 : 0]++;
			}
			// Units per owner, and those that cost support (own nationality, a type that needs support)
			const unitsOf = {}, supportedOf = {};
			for (const u of findAll (b, 'UNIT', gameOff)) if (i32 (u + 4) === 472) {
				const ow = i32 (u + 28), t = rules.units[i32 (u + 40)];
				unitsOf[ow] = (unitsOf[ow] || 0) + 1;
				const lo = leads.find ((o) => i32 (o + 8) === ow);
				if (lo && i32 (u + 32) === i32 (lo + 12) && t && t.requiresSupport) supportedOf[ow] = (supportedOf[ow] || 0) + 1;
			}
			// AI attitude toward you, transcribed from the game (GOG Leader_get_attitude_toward 0x440100; checked in-game: 4 of 4
			// civilizations). Lower is better. The AI's memory of each player is 19 ints at LEAD +412 + 76 x player (field
			// meanings inferred from the code that writes them). Not decoded: resource deals (-5 each) and the game's AI
			// aggression setting (assumed normal). A reason is [text, points, details]: details.note, details.fades (how the
			// game forgets it: AI begin_turn 0x446C68, each turn 1 is forgotten with chance 1/N) and details.by, one entry per
			// other civ: { civ, parts: [[text, points]...] }.
			const leadOf = {};
			for (const o of leads) { const id = i32 (o + 8); if (! (id in leadOf)) leadOf[id] = o; }
			const cultureOf = (o) => { const k = leads.indexOf (o), c = culs.find ((x) => x > o && (k + 1 >= leads.length || x < leads[k + 1])); return c ? i32 (c + 12) : 0; };
			const yourNationals = {};
			for (const u of findAll (b, 'UNIT', gameOff)) if (i32 (u + 4) === 472 && i32 (u + 32) === playerRace) yourNationals[i32 (u + 28)] = (yourNationals[i32 (u + 28)] || 0) + 1;
			const M = world ? tdiv (world.width + world.height, 2) : 100, band = tdiv (M, 10);
			const atWarL = (a, k) => b[a + 3356 + k] !== 0;
			const attitudeOf = (A) => {
				const a = leadOf[A], t = mine, T = player, reasons = [];
				const add = (v, why, details = {}) => { if (v) reasons.push ([why, v, details]); return v; };
				const civA = rules.civs[i32 (a + 12)] || {}, civT = rules.civs[i32 (t + 12)] || {};
				const rp = (lo, k, i) => i32 (lo + 412 + 76 * k + 4 * i), m = (i) => rp (a, T, i);
				const lasts = 'Stays for most of the game', times = (n) => n > 1 ? ` ×${n}` : '';
				const slowly = (n) => `One is forgotten about every ${n} turns`;
				const capped = (n, most) => n > most ? `They remember ${n}; it counts at most ${most}. ` : '';
				let agg = (civA.aggression || 0) + tdiv (result.difficultyId, 2) - tdiv (rules.difficulties.length, 6);
				agg = Math.max (-2, Math.min (2, agg));
				let s = add (agg, agg > 0 ? 'aggressive by nature' : 'peaceful by nature', { note: 'Their civilization\'s aggression level and the difficulty. You can\'t change it' });
				s += add (4 * m (0), `you declared war on them${times (m (0))}`, { fades: lasts });
				s += add (Math.min (4 * m (1), 8), `you broke a deal with them${times (m (1))}`, { note: 'A deal ended early. A cut trade route counts too, when you were the seller', fades: lasts });
				s += add (Math.min (8 * m (2), 16), `you made a separate peace while allied with them${times (m (2))}`, { fades: lasts });
				s += add (Math.min (2 * m (3), 4), `you declared war with a treaty in force${times (m (3))}`, { fades: lasts });
				s += add (Math.min (m (5), 10), 'you killed their units', { note: capped (m (5), 10).trim (), fades: 'One is forgotten about every 4 turns' });
				s += add (-Math.min (tdiv (m (9), 10), 10), 'your gifts', { note: capped (m (9), 100).replace ('counts', 'counts for'), fades: 'About 10 gold of it is forgotten each turn' });
				s += add (16 * (2 * m (11) + m (12)), 'nuclear attacks', { note: [m (11) && `${m (11)} on them`, m (12) && `${m (12)} on others`].filter (Boolean).join (', '), fades: lasts });
				s += add (Math.min (m (13), 10) + Math.min (m (14), 10), 'war damage you did', { note: `Bombardment, combat, captured cities, pillage. ${capped (m (13), 10)}${m (14) ? `${m (14)} from this turn` : ''}`.trim (), fades: 'About 1 every 2 turns; at peace it also halves' });
				s += add (16 * m (16), `cities of their people destroyed${times (m (16))}`, { note: 'You razed or disbanded them', fades: lasts });
				s += add (4 * m (4), `you were caught spying${times (m (4))}`, { fades: slowly (32) });
				s += add (2 * m (6), `you demanded tribute${times (m (6))}`, { fades: slowly (64) });
				s += add (-m (7), `you accepted their demands${times (m (7))}`, { fades: slowly (32) });
				s += add (m (8), `you refused their demands${times (m (8))}`, { fades: slowly (32) });
				s += add (-Math.min (m (10), 1), 'you made deals with them', { fades: 'Each deal is forgotten after about 16 turns' });
				s += add (-Math.min (m (15), 10), `you left them a city you could take${times (m (15))}`, { fades: lasts });
				s += add (m (17), `you starved or used up their people${times (m (17))}`, { note: 'Their citizens in your cities that starved or were spent to hurry production, or captured units used up. Not combat', fades: lasts });
				s += add (m (18), `you told their troops to leave or face war${times (m (18))}`, { fades: slowly (32) });
				s += add (yourNationals[A] || 0, 'they hold units of your nationality', { note: '1 for each, such as captured Workers' });
				if (i32 (t + 3996 + 4 * A)) { const bits = i32 (t + 3996 + 4 * A) >>> 0;
					s += add (10, 'you have allies against them', { by: [...Array (32).keys ()].filter ((j) => (bits >>> j) & 1).map ((civ) => ({ civ, parts: [] })) }); }
				if (i32 (t + 4124 + 4 * A)) s += add (atWarL (a, T) ? 2 : 10, 'your embargo against them');
				if (atWarL (a, T)) s += add (5, 'at war with you');
				else { const f = i32 (a + 3740 + 4 * T); if (f & 16) s += add (5, 'your troops in their land: told to leave'); else if (f & 8) s += add (1, 'your troops in their land: asked to leave'); }
				const gT = i32 (t + 140), gA = i32 (a + 140), govName = (g) => (rules.governments[g] || {}).name || '?';
				if (gT !== gA) s += add (gT === civA.shunnedGov ? 5 : 1, gT === civA.shunnedGov ? 'you have the government they hate' : 'different government', { note: `You: ${govName (gT)}, they: ${govName (gA)}` });
				else if (gT === civA.favoriteGov) s += add (-5, 'same government, their favorite', { note: govName (gA) });
				const ca = cultureOf (a), ct = cultureOf (t), cultures = { note: `You ${ct}, they ${ca}. It counts below half or above double theirs` };
				if (ct < tdiv (ca, 2)) s += add (1, 'they have much more culture', cultures); else if (ct > 2 * ca) s += add (-1, 'you have much more culture', cultures);
				if (b[a + 3388 + T]) s += add (atWarL (a, T) ? 1 : -2, 'they have an embassy with you', { note: atWarL (a, T) ? 'At war it counts against you' : '' });
				if (civT.cultureGroup === civA.cultureGroup) s += add (-1, 'same culture group');
				const tb = i32 (a + 3868 + 4 * T);
				if ((tb & 4) || (tb & 1)) s += add (-10, 'mutual protection pact');
				if (tb & 2) s += add (-5, 'right of passage');
				const shared = [];
				for (let j = 1; j < 32; j++) if (leadOf[j] && ((remaining >>> j) & 1) && ((i32 (a + 3996 + 4 * j) >>> T) & 1)) shared.push ({ civ: j, parts: [['allied together against them', -2]] });
				s += add (-2 * shared.length, 'allied with you', { by: shared });
				const common = [], total = (by) => by.reduce ((n, x) => n + x.parts.reduce ((k, y) => k + y[1], 0), 0);
				for (let j = 1; j < 32; j++) {
					const lj = leadOf[j];
					if (! lj || ! ((remaining >>> j) & 1) || ! atWarL (a, j)) continue;
					if (atWarL (t, j)) common.push ({ civ: j, parts: [['you are both at war with them', -3], ['war damage you did to them', -Math.min (rp (lj, T, 13), 5) - Math.min (rp (lj, T, 14), 1)],
						['their units you killed', -Math.min (rp (lj, T, 5), 4)], ['you were caught spying on them', -Math.min (rp (lj, T, 4), 2)]].filter ((x) => x[1]) });
					else if (i32 (t + 4124 + 4 * j)) common.push ({ civ: j, parts: [['your embargo against them', -2]] });
				}
				s += add (total (common), 'common enemies', { by: common });
				// What the civs that A knows (and isn't at war with) hold against you
				const SPREAD = [[0, 2, 'you declared war on them'], [1, 2, 'you broke a deal with them'], [2, 3, 'you made a separate peace while allied with them'],
					[3, 1, 'you declared war with a treaty in force'], [16, 8, 'you destroyed cities of their people'], [17, 1, 'you starved or used up their people']];
				const spread = [];
				for (let j = 1; j < 32; j++) {
					const lj = leadOf[j];
					if (! lj || j === A || j === T || (atWarL (a, j) && ((remaining >>> j) & 1)) || ! (i32 (a + 3740 + 4 * j) & 1)) continue;
					const parts = SPREAD.map (([i, most, text]) => [text + times (rp (lj, T, i)), Math.min (rp (lj, T, i), most)]).filter ((x) => x[1]);
					if (parts.length) spread.push ({ civ: j, parts, destroyed: ! ((remaining >>> j) & 1) });
				}
				s += add (total (spread), 'what you did to others', { note: 'Civilizations they know, except their enemies. Each kind counts only up to a small maximum', by: spread, fades: lasts });
				if (s < 0 && atWarL (a, T)) { reasons.push (['at war: good feeling ignored', -s, {}]); s = 0; }
				if (s < 0 && i32 (t + 16) > i32 (a + 16)) { reasons.push (['you are stronger: good feeling halved', tdiv (s, 2) - s, { note: 'By the game\'s power ranking' }]); s = tdiv (s, 2); }
				s = Math.max (-M, Math.min (M, s));
				const word = s < -band ? 'Gracious' : s > band ? 'Furious' : s < 0 ? 'Polite' : s === 0 ? 'Cautious' : 'Annoyed';
				return { score: s, word, reasons, band };
			};
			// Trade screen (GOG 0x50FA60): a tech is listed when one side knows it and the other can research it
			// (0x561580: all prerequisites known, its era not later than the receiver's era, LEAD +224) and it may be traded
			// (0x437F80: TECH +104 bit 0x80000 clear). No embassy needed (checked in-game).
			const techsOk = result.knownTechs !== null;
			const knows = (p, t) => ((i32 (techStart + 4 * t) >>> p) & 1) === 1;
			const canReceive = (lo, p, t) => ! knows (p, t) && ! rules.techs[t].noTrade && rules.techs[t].era <= i32 (lo + 224) &&
				rules.techs[t].prereqs.every ((x) => knows (p, x));
			const tradeTechs = (from, to, toLead) => techsOk ? rules.techs.map ((t, k) => knows (from, k) && canReceive (toLead, to, k) ? t.name : null).filter (Boolean) : null;
			// Resources a civ reaches from its own sources (GOOD +60 class: 1 luxury, 2 strategic), with its source count.
			// The count is the game's own (Leader +5656, one byte per GOOD: available sources − 1; trade check exe 0x55EAE0),
			// stored after the fixed LEAD part. The Leader load (GOG 0x5599A7..0x559B55) reads, in order: GOOD count × 96 bytes
			// (Leader +5652), GOOD count bytes (+5656), then 5 arrays of LEAD +392 ints; the CULT record follows. Checked on the
			// saves: byte + 1 = connected source tiles − the resource's exports (details in CLAUDE.md). Without the bytes: the source tiles below.
			const G = rules.goods.length;
			const tables = {}; // player -> { rows: Leader +5652, counts: Leader +5656 } or null
			const tableOf = (p) => {
				if (p in tables) return tables[p];
				const lo = leadOf[p], k = leads.indexOf (lo); if (lo === undefined) return (tables[p] = null);
				const c = culs.find ((x) => x > lo && (k + 1 >= leads.length || x < leads[k + 1])), n = i32 (lo + 392);
				const end = c === undefined ? -1 : c - 20 * n;
				return (tables[p] = n >= 0 && end - 97 * G >= lo + 8 + i32 (lo + 4) ? { rows: end - 97 * G, counts: end - G } : null);
			};
			const sourcesOf = (p, k) => { const t = tableOf (p);
				return t ? b[t.counts + k] + 1 : result.resourceTiles ? ((result.resourceTiles[p] || {})[k] || 0) : null; };
			// Imports: in a civ's Leader +5652 row of a GOOD (32 entries of 3 bytes, one per civ), bytes 0 and 1 both set at
			// another civ's entry; the seller's count drops by it (CLAUDE.md, Open items). CITY +132 leaves imports out.
			const imports = (p, k) => { const t = tableOf (p), r = t ? t.rows + 96 * k : 0;
				if (t) for (let j = 0; j < 32; j++) if (j !== p && b[r + 3 * j] && b[r + 3 * j + 1]) return true;
				return false; };
			const reached = (p, type) => rules.goods.map ((g, k) => g.type === type && ((resMask[p] >>> k) & 1) ? { name: g.name, k, sources: sourcesOf (p, k) } : null).filter (Boolean);
			// What 'from' can sell 'to': reached by 'from', neither reached nor imported by 'to', with a spare source (2 or more
			// available). An AI doesn't sell its last source, and the player keeps theirs; an unknown count isn't listed
			const sellable = (from, to, type) => { const theirs = new Set (reached (to, type).map ((x) => x.k));
				return reached (from, type).filter ((x) => ! theirs.has (x.k) && ! imports (to, x.k) && x.sources !== null && x.sources >= 2); };
			// Trade routes, transcribed from the game. A resource deal needs a route between the two capitals (GOG 0x55E9B0) in
			// the network of either civ (Trade_Net_have_trade_connection 0x57F0A0), contact and no trade embargo (LEAD +4124).
			// A civ's network (Trade_Net_recompute_city_connections 0x57D980) joins every city on the map, whoever owns it:
			// 1. by road: a chain of tiles with a road, none in territory of a civ it is at war with (0x5DA060; rivers don't count);
			// 2. by air: both cities have an Airport-type building;
			// 3. by sea: both have a Harbor-type building and a chain of water or city tiles joins them (0x57F360 with flags
			//    0x1009): explored by the civ (TILE +84), no enemy territory, no enemy unit with attack or defence on the way,
			//    Sea and Ocean tiles only with their tech (or the Great Lighthouse for Sea).
			// By air and by sea the two cities' owners must be at peace with each other.
			const tradeRoutes = () => {
				if (! mapTiles || ! result.knownTechs) return null;
				const { tile, terrain, isWater, first, count, around, W } = mapTiles, at = (o) => (o - first) / 212;
				const cities = [];
				for (const off of findAll (b, 'CITY', gameOff)) if (i32 (off + 4) === 136) {
					const x = i16 (off + 12), y = i16 (off + 14), o = tile (x, y);
					if (o < 0 || i16 (o + 30) !== i32 (off + 8)) continue;
					const owner = u8 (off + 16), binf = off + CITY_FIXED + i32 (off + 552) * CTZN_SIZE, own = new Set ();
					const n = i32 (binf + 8), bitm = binf + 12 + 12 * n;
					if (readAscii (b, binf, 4) === 'BINF' && n >= 0 && n < 1024 && readAscii (b, bitm, 4) === 'BITM')
						for (let k = 0; k < Math.min (256, n); k++) if ((b[bitm + 8 + (k >> 3)] >> (k & 7)) & 1) own.add (k);
					const has = (f) => [...own].some ((k) => { const bd = rules.buildings[k]; return bd && bd[f] && ! (bd.obsoleteBy >= 0 && knows (owner, bd.obsoleteBy)); });
					cities.push ({ id: i32 (off + 8), owner, k: at (o), harbor: has ('waterTrade'), airport: has ('airTrade'), seaWonder: has ('seaWonder') });
				}
				// The civ with a fighting unit on each tile (get_combat_occupier 0x56D340)
				const unitAt = new Map ();
				for (const u of findAll (b, 'UNIT', gameOff)) if (i32 (u + 4) === 472) {
					const t = rules.units[i32 (u + 40)], o = t && (t.attack > 0 || t.defence > 0) ? tile (i32 (u + 12), i32 (u + 16)) : -1;
					if (o >= 0) unitAt.set (at (o), i32 (u + 28));
				}
				const cols = W / 2;
				const next = (k) => { const y = Math.floor (k / cols), x = 2 * (k % cols) + (y & 1); return around.map (([dx, dy]) => tile (x + dx, y + dy)).filter ((o) => o >= 0).map (at); };
				// Numbers the connected areas of the tiles that pass
				const areas = (pass) => { const of = new Int32Array (count).fill (-1); let n = 0;
					for (let k0 = 0; k0 < count; k0++) { if (of[k0] >= 0 || ! pass (k0)) continue;
						const stack = [k0]; of[k0] = n;
						while (stack.length) for (const k of next (stack.pop ())) if (of[k] < 0 && pass (k)) { of[k] = n; stack.push (k); }
						n++; }
					return of; };
				const isCity = new Set (cities.map ((c) => c.k)), nets = {};
				const network = (N) => {
					if (nets[N]) return nets[N];
					const lo = leadOf[N], enemy = (p) => p >= 0 && p < 32 && b[lo + 3356 + p] !== 0, T = (k) => first + 212 * k;
					const tech = (f) => rules.techs.some ((t, k) => t[f] && knows (N, k));
					const sea = tech ('seaTrade') || cities.some ((c) => c.owner === N && c.seaWonder), ocean = tech ('oceanTrade');
					const road = areas ((k) => (b[T (k) + 52] & 1) !== 0 && ! (b[T (k) + 9] > 0 && enemy (b[T (k) + 9])));
					const base = (k) => { const o = T (k), t = terrain (o);
						return ((i32 (o + 84) >>> N) & 1) === 1 && (isWater (o) || isCity.has (k)) && (t !== 12 || sea) && (t !== 13 || ocean); };
					const open = areas ((k) => base (k) && ! (b[T (k) + 9] > 0 && enemy (b[T (k) + 9])) && ! (unitAt.has (k) && enemy (unitAt.get (k))));
					const up = cities.map ((c, i) => i), root = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; }, by = { road: null, air: null, sea: null };
					const join = (i, j) => { up[root (i)] = root (j); };
					const peace = (i, j) => { const l = leadOf[cities[i].owner]; return ! (l && b[l + 3356 + cities[j].owner]); };
					const snap = () => cities.map ((c, i) => root (i));
					const firstIn = {}; cities.forEach ((c, i) => { const a = road[c.k]; if (a < 0) return; if (a in firstIn) join (i, firstIn[a]); else firstIn[a] = i; });
					by.road = snap ();
					cities.forEach ((c, i) => { if (c.airport) for (let j = i + 1; j < cities.length; j++) if (cities[j].airport && peace (i, j) && ((i32 (T (cities[j].k) + 84) >>> N) & 1)) join (i, j); });
					by.air = snap ();
					// The first city's own tile isn't tested for enemies, only the tiles the route enters
					cities.forEach ((c, i) => { if (! c.harbor || ! base (c.k)) return;
						const reach = new Set (next (c.k).map ((k) => open[k]).filter ((a) => a >= 0));
						for (let j = i + 1; j < cities.length; j++) if (cities[j].harbor && peace (i, j) && reach.has (open[cities[j].k])) join (i, j); });
					by.sea = snap ();
					return (nets[N] = by);
				};
				const index = new Map (cities.map ((c, i) => [c.id, i]));
				// The route between two civs: { ok, by: 'road' | 'air' | 'sea' } or { ok: false, why }
				const route = (A, B) => {
					const a = leadOf[A], z = leadOf[B], i = index.get (i32 (a + 24)), j = index.get (i32 (z + 24));
					if (i === undefined || j === undefined) return { ok: false, why: 'no capital' };
					if (i32 (a + 4124 + 4 * B) || i32 (z + 4124 + 4 * A)) return { ok: false, why: 'trade embargo' };
					for (const by of ['road', 'air', 'sea']) for (const N of [A, B]) { const m = network (N)[by]; if (m[i] === m[j]) return { ok: true, by }; }
					// Your side only: whether your capital's road network has a harbour city
					const by = network (A).road;
					return { ok: false, why: 'no route', harbor: cities.some ((c, n) => c.owner === A && c.harbor && by[n] === by[i]) };
				};
				return route;
			};
			// Net gold per turn of a player (GOG Leader_compute_income 0x55DD50): cities' gold with tax collectors + gold per
			// turn received - paid (living players only) - building upkeep - unit support. Unit support (0x55D310): an AI
			// player gets DIFF +92 more free units, and DIFF +96 per city. Left out: a per-city term (City +624 in memory) and
			// interest (Wall Street-type wonders). Checked: France 136 + 18 - 6 - 26 - 42 = 80.
			const alive = (k) => ((remaining >>> k) & 1) === 1;
			const netGold = (lo) => {
				const id = i32 (lo + 8), gv = rules.governments[i32 (lo + 140)], dv = rules.difficulties[result.difficultyId];
				let gIn = 0, gOut = 0;
				for (const [kk, other] of Object.entries (leadOf)) {
					const kn = +kk; if (kn === id || ! alive (kn)) continue;
					gIn += Math.max (0, i32 (other + 3612 + 4 * id)); gOut += Math.max (0, i32 (lo + 3612 + 4 * kn));
				}
				let support = 0;
				if (gv && gv.freeUnits >= 0) {
					const cl = sizeClasses[id] || [0, 0, 0], cities = cl[0] + cl[1] + cl[2];
					let allowed = gv.freeUnits + cl[0] * gv.freePerSize[0] + cl[1] * gv.freePerSize[1] + cl[2] * gv.freePerSize[2];
					if (! ((humanBits >>> id) & 1) && dv) allowed += dv.aiFreeUnits + dv.aiFreeUnitsPerCity * cities;
					if (cities) support = Math.max (0, (supportedOf[id] || 0) - allowed) * gv.unitCost;
				}
				const parts = { cities: cityGold[id] || 0, received: gIn, paid: gOut, upkeep: upkeep[id] || 0, units: support };
				return { ...parts, net: parts.cities + gIn - gOut - parts.upkeep - support };
			};
			const routeTo = tradeRoutes ();
			result.treasury = i32 (mine + 48) + i32 (mine + 52);
			leads.forEach ((o, k) => {
				const id = i32 (o + 8), race = i32 (o + 12);
				if (id <= 0 || id === player || id >= 32 || race < 0 || ! rules.civs[race]) return;
				const contact = i32 (mine + 3740 + 4 * id);
				if (! contact) return; // never met
				const cult = culs.find ((c) => c > o && (k + 1 >= leads.length || c < leads[k + 1]));
				const alliedAgainstYou = [];
				const bits = i32 (o + 3996 + 4 * player) >>> 0;
				for (let j = 0; j < 32; j++) if ((bits >>> j) & 1) alliedAgainstYou.push (j);
				// Your allies against them: your LEAD +3996 + 4 x their id (checked in-game: Japan and France against the Ottomans
				// and the Celts)
				const yourAllies = [];
				const mineBits = i32 (mine + 3996 + 4 * id) >>> 0;
				for (let j = 0; j < 32; j++) if ((mineBits >>> j) & 1) yourAllies.push (j);
				const cities = i32 (o + 384);
				if (cities === (owners[id] || 0)) cityOk++;
				result.players.push ({
					id, race, name: rules.civs[race].noun, alive: ((remaining >>> id) & 1) === 1,
					government: (rules.governments[i32 (o + 140)] || {}).name || '?', cities,
					culture: cult ? i32 (cult + 12) : null, culturePerTurn: cult ? i32 (cult + 16) : null,
					atWar: b[mine + 3356 + id] !== 0, embassy: b[mine + 3388 + id] !== 0,
					alliedAgainstYou, yourAllies,
					// Treaty bits (LEAD +3868): bit1 right of passage (checked in-game: Japan and France, both ways); other bits unknown
					rightOfPassage: ((i32 (mine + 3868 + 4 * id) >>> 1) & 1) === 1,
					attitude: attitudeOf (id),
					// Your war weariness points toward them (LEAD +3228; Leader +0xCB0 in memory)
					warWeariness: i32 (mine + 3228 + 4 * id),
					// { ok, by: 'road' | 'air' | 'sea' } or { ok: false, why }; null: not known
					route: routeTo && ((remaining >>> id) & 1) ? routeTo (player, id) : null,
					techsTheyGive: tradeTechs (id, player, mine), techsYouGive: tradeTechs (player, id, o),
					luxBuy: sellable (id, player, 1), luxSell: sellable (player, id, 1),
					resBuy: sellable (id, player, 2), resSell: sellable (player, id, 2),
					// Treasury: LEAD +48 + +52 (GOG Leader_set_treasury 0x4C2350 splits it in two)
					treasury: i32 (o + 48) + i32 (o + 52),
					// Most gold per turn an AI agrees to pay (GOG Leader_consider_trade 0x440EE0): more than its net gold per
					// turn - its cities - 1 and it refuses the deal. Checked in-game: France 80 - 12 - 1 = 67
					income: netGold (o), maxGpt: Math.max (0, netGold (o).net - cities - 1)
				});
			});
			// Every resource deal in force must have a route
			if (routeTo) {
				let deals = 0, routed = 0;
				const ids = Object.keys (leadOf).map (Number).filter ((q) => q > 0 && alive (q));
				for (const q of ids) { const t = tableOf (q); if (! t) continue;
					rules.goods.forEach ((g, n) => { for (const j of ids) { const e = t.rows + 96 * n + 3 * j;
						if (j !== q && b[e] && b[e + 1]) { deals++; if (routeTo (q, j).ok) routed++; } } }); }
				if (deals) diag.push (`Trade routes: ${routed} of ${deals} resource deals in force have a route by the game's rule`);
			}
			// Research. The cost of a tech in beakers, transcribed from the game (GOG 0x569C10), integer steps as in the exe:
			//   v = TECH cost × f × (D − n) / D, D = 7 × (players − 1) / 4, n = living civs you have contact with that know it
			//   cost = v × the world size's tech rate / (10 × the difficulty's cost factor, at most 10), at least 1
			// f = 10 for a human, the difficulty's factor for an AI; halved with accelerated production; 1..10. players = the
			// remaining players' bits, the barbarians' included.
			// A turn limit then applies to the cost (0x569E80): at least minTurns × and at most maxTurns × the science per turn.
			{
				const R = rules.research, size = world && rules.worldSizes[world.sizeId], dv = rules.difficulties[result.difficultyId];
				if (techsOk && size && size.techRate > 0 && dv) {
					let bits = 0; for (let k = 0; k < 32; k++) bits += (remaining >>> k) & 1;
					const D = tdiv (7 * bits - 7, 4), nT = rules.techs.length;
					const costFor = (lo, t) => {
						const id = i32 (lo + 8), human = ((humanBits >>> id) & 1) === 1;
						const f = Math.max (1, Math.min (10, result.accelerated ? tdiv (human ? 10 : dv.costFactor, 2) : human ? 10 : dv.costFactor));
						const known = [];
						if (t < nT) for (let k = 1; k < 32; k++) if (alive (k) && (i32 (lo + 3740 + 4 * k) & 1) && knows (k, t)) known.push (k);
						const v = t >= nT ? (R ? R.futureCost * f : 0) : D ? tdiv ((D - known.length) * rules.techs[t].cost * f, D) : 0;
						return { cost: Math.max (1, tdiv (v * size.techRate, 10 * Math.min (10, dv.costFactor))), known, full: t >= nT ? null : Math.max (1, tdiv (rules.techs[t].cost * f * size.techRate, 10 * Math.min (10, dv.costFactor))) };
					};
					const open = rules.techs.map ((t, k) => k).filter ((k) => ! knows (player, k) && rules.techs[k].era >= 0 && rules.techs[k].era <= i32 (mine + 224) && rules.techs[k].prereqs.every ((x) => knows (player, x)));
					if (result.knownTechs.size === nT) open.push (nT);
					const current = i32 (mine + 232), stored = i32 (mine + 228), turns = i32 (mine + 236);
					const civName = (k) => { const c = leadOf[k] && rules.civs[i32 (leadOf[k] + 12)]; return c ? c.noun : `Player ${k}`; };
					result.research = {
						current, stored, turns, limits: R || null,
						techs: open.map ((k) => { const c = costFor (mine, k); return { id: k, name: k < nT ? rules.techs[k].name : 'Future tech', era: k < nT ? rules.techs[k].era : null, cost: c.cost, full: c.full, knownBy: c.known.map (civName), current: k === current }; })
					};
					result.techCostOf = (p, t) => leadOf[p] ? costFor (leadOf[p], t) : null;
					// Turns to finish with this science per turn (GOG 0x566150), the turn limits applied; null with no science
					result.researchTurns = (t, science) => {
						if (! (science > 0)) return null;
						const cur = t.current, a = cur ? stored : 0, n = cur ? turns : 0, left = Math.max (0, t.cost - a);
						const lo = R ? Math.max (0, R.minTurns - n) * science : 0, hi = R ? Math.max (0, R.maxTurns - n) * science : Infinity;
						const need = hi < lo || left < lo ? lo : Math.min (left, hi);
						return { turns: Math.max (1, Math.ceil (need / science)), limit: need === left ? '' : need === lo ? 'min' : 'max' };
					};
					diag.push (`Research: ${open.length} techs open; tech rate ${size.techRate}, difficulty factor ${dv.costFactor}, ${bits} players with the barbarians` + (R ? `, ${R.minTurns} to ${R.maxTurns} turns` : ''));
				}
			}
			// Who holds each luxury and strategic resource, among you and the living civs you have met. Own sources: CITY +132
			// (what the civ's cities reach), with the count available after exports. Imports: the Leader +5652 row (bytes 0
			// and 1 at the seller's entry; seen on the saves, not confirmed in-game), so only where the bytes were read.
			{
				const holders = [{ id: player, name: 'You', you: true }, ...result.players.filter ((p) => p.alive).map ((p) => ({ id: p.id, name: p.name }))];
				const nameOf = Object.fromEntries (holders.map ((h) => [h.id, h.name]));
				const importsFrom = (p, k) => { const t = tableOf (p), r = t ? t.rows + 96 * k : 0, from = [];
					if (t) for (let j = 0; j < 32; j++) if (j !== p && b[r + 3 * j] && b[r + 3 * j + 1]) from.push (j);
					return from; };
				result.resources = rules.goods.map ((g, k) => g.type === 1 || g.type === 2 ? {
					name: g.name, k, type: g.type === 1 ? 'Luxury' : 'Strategic',
					holders: holders.map ((h) => {
						const own = ((resMask[h.id] >>> k) & 1) === 1, from = importsFrom (h.id, k);
						return own || from.length ? { id: h.id, name: h.name, you: !! h.you, own, sources: own ? sourcesOf (h.id, k) : null,
							importsFrom: from.map ((j) => nameOf[j] || 'a civ you haven\'t met') } : null;
					}).filter (Boolean)
				} : null).filter (Boolean);
			}
			// War weariness in your cities (GOG 0x4BD780 and 0x4BD6D0), checked against the cause shares the game stores
			{
				const gov = rules.governments[government];
				const level = gov ? gov.warWeariness : 0;
				const enemies = result.players.filter ((p) => p.alive && p.atWar).map ((p) => p.warWeariness);
				const police = new Set (rules.buildings.map ((x, k) => x.reducesWarWeariness ? k : -1).filter ((k) => k >= 0));
				const suffrage = new Set (rules.buildings.map ((x, k) => x.warWearinessWonder ? k : -1).filter ((k) => k >= 0));
				const known = (k) => result.knownTechs ? result.knownTechs.has (k) : false;
				const suffrageCount = [...suffrage].filter ((k) => result.cities.some ((c) => c.buildings && c.buildings.has (k))).length;
				const content = (rules.difficulties[result.difficultyId] || {}).contentCitizens;
				let checked = 0, match = 0;
				for (const c of result.cities) {
					const policeHere = c.buildings ? [...police].filter ((k) => c.buildings.has (k) && ! (rules.buildings[k].obsoleteBy >= 0 && known (rules.buildings[k].obsoleteBy))).length : 0;
					c.warWeariness = warWearinessCity (level, enemies, c.size, policeHere, suffrageCount);
					const s = c.unhappyCauses;
					if (content === undefined || ! s.some ((v) => v) || s[0] || s.slice (3).some ((v) => v)) continue;
					const base = Math.max (0, c.size - c.specialists - content), tot = base + c.warWeariness.unhappy;
					if (! tot) continue;
					checked++;
					if (Math.floor (100 * base / tot) === s[1] && Math.floor (100 * c.warWeariness.unhappy / tot) === s[2]) match++;
					else c.warWeariness.mismatch = true;
				}
				result.warWeariness = { level, government: gov ? gov.name : '?', checked, match, suffrage: suffrageCount };
				diag.push (`War weariness (${gov ? gov.name : '?'}, level ${level}): the formula matches the game's unhappiness causes in ${match}/${checked} cities (the others have no unhappy citizen or another cause)`);
			}
			// Citizens' moods (GOG City_recompute_happiness 0x4BCFF0): the sums of content steps C and luxury steps L of a
			// city, and what they do to its citizens (moodsOf). Checked against the stored moods of every civilization's cities.
			result.mood = null;
			if (rules.mood && rules.mood.luxuryPerFace > 0) {
				const all = [], lists = {}; // every city; per player: its cities
				for (const off of findAll (b, 'CITY', gameOff)) {
					const n = i32 (off + 4) === 136 ? i32 (off + 552) : -1;
					if (n < 0 || n > 255 || off + CITY_FIXED + n * CTZN_SIZE > b.length) continue;
					const x = { id: i32 (off + 8), x: i16 (off + 12), y: i16 (off + 14), owner: u8 (off + 16), size: n, moods: [0, 0, 0, 0, 0], races: {},
						mask: i32 (off + 132), luxury: i32 (off + 516), specialistLuxury: i32 (off + 528), disorder: (b[off + 24] & 1) !== 0,
						drafted: i32 (off + 88), propaganda: i32 (off + 352), hurried: i32 (off + 356), causes: Array.from (b.subarray (off + 152, off + 161)), buildings: new Set () };
					for (let k = 0; k < n; k++) {
						const c = off + CITY_FIXED + k * CTZN_SIZE, t = i32 (c + 272), r = i32 (c + 296);
						if (t >= 0 && t <= 4) x.moods[t]++;
						if (t !== 3) x.races[r] = (x.races[r] || 0) + 1;
					}
					const binf = off + CITY_FIXED + n * CTZN_SIZE, m = i32 (binf + 8), bitm = binf + 12 + 12 * m;
					if (readAscii (b, binf, 4) === 'BINF' && m >= 0 && m < 1024 && readAscii (b, bitm, 4) === 'BITM')
						for (let k = 0; k < Math.min (256, m); k++) if ((b[bitm + 8 + (k >> 3)] >> (k & 7)) & 1) x.buildings.add (k);
					all.push (x); (lists[x.owner] = lists[x.owner] || []).push (x);
				}
				const military = {}; // units with attack or defence on each tile (GOG count_units_at, filter 4)
				for (const u of findAll (b, 'UNIT', gameOff)) if (i32 (u + 4) === 472) {
					const t = rules.units[i32 (u + 40)];
					if (t && (t.attack > 0 || t.defence > 0)) { const key = i32 (u + 12) + ',' + i32 (u + 16); military[key] = (military[key] || 0) + 1; }
				}
				const raceOf = {}, alive = i32 (gameOff + 84); for (const p in leadOf) raceOf[p] = i32 (leadOf[p] + 12);
				const bornOf = (p) => (rules.difficulties[i32 (leadOf[p] + 28)] || rules.difficulties[result.difficultyId] || {}).contentCitizens || 0; // each player's own difficulty
				const continent = (x) => { const o = mapTiles ? mapTiles.tile (x.x, x.y) : -1; return o < 0 ? 0 : i16 (o + 34); };
				// Luxuries in a city: the civ's own and imported ones (its trade table) with a route to the capital, else the city's own
				const luxuriesIn = (x) => {
					const t = tableOf (x.owner), out = [];
					const from = (k, own) => { for (let j = 0; j < 32; j++) if ((j === x.owner) === own && b[t.rows + 96 * k + 3 * j] && b[t.rows + 96 * k + 3 * j + 1]) return true; return false; };
					const has = (k) => ((x.mask >>> k) & 1) === 1;
					const linked = !! t && ! rules.goods.some ((g, k) => g.type === 1 && from (k, true) && ! has (k));
					rules.goods.forEach ((g, k) => { if (g.type === 1 && (has (k) || (linked && from (k, false)))) out.push ({ name: g.name, imported: ! has (k) }); });
					return out;
				};
				// The steps of a city of 'size' citizens. gov: a government to try; set: its buildings; luxury: its luxury from the
				// slider and from specialists; units: its military units
				const sums = (x, size, { gov, set = x.buildings, luxury, units, resisters = 0 }) => {
					const p = x.owner, lo = leadOf[p], known = knownBy (p), g = rules.governments[gov] || {}, mates = (lists[p] || []).filter ((y) => y !== x);
					const works = (bd) => ! obsoleteFor (bd, known) && (bd.government < 0 || bd.government === gov);
					const ownedWonder = (k) => rules.buildings[k].greatWonder && (set.has (k) || mates.some ((y) => y.buildings.has (k)));
					const doubled = new Set (); rules.buildings.forEach ((bd, k) => { if (bd.greatWonder && bd.doublesMood >= 0 && works (bd) && ownedWonder (k)) doubled.add (bd.doublesMood); });
					const buildings = []; let police = 0, suffrage = 0, table = false;
					rules.buildings.forEach ((bd, k) => {
						const here = set.has (k), current = ! obsoleteFor (bd, known);
						if (here && current && bd.reducesWarWeariness) police++;
						if (here && bd.luxuryTrade && current) table = true;
						if (bd.warWearinessWonder && current && ownedWonder (k)) suffrage++;
						if (! (bd.contentAll || bd.contentHere || bd.unhappyAll || bd.unhappyHere) || (bd.greatWonder && ! works (bd))) return;
						const f = doubled.has (k) ? 2 : 1;
						const others = bd.continentOnly ? mates.filter ((y) => y.buildings.has (k) && continent (y) === continent (x)).length
						                                : mates.filter ((y) => y.buildings.has (k)).length + (here && ! current ? 1 : 0);
						const C = f * ((here && current ? Math.max (0, bd.contentHere) : 0) + others * Math.max (0, bd.contentAll));
						const L = f * ((here && current ? Math.max (0, bd.unhappyHere) : 0) + others * Math.max (0, bd.unhappyAll));
						if (C || L) buildings.push ({ name: bd.name, content: C, unhappy: L });
					});
					const points = []; let atWarHere = 0;
					for (const q in leadOf) if (+q && ((alive >>> +q) & 1) && b[lo + 3356 + +q]) {
						points.push (i32 (lo + 3228 + 4 * +q));
						if (raceOf[q] !== raceOf[p]) atWarHere += x.races[raceOf[q]] || 0;
					}
					const luxuries = luxuriesIn (x), n = Math.min (11, luxuries.length), per = (turns, by) => turns > 0 && by > 0 ? tdiv (turns - 1, by) + 1 : 0;
					const r = { born: bornOf (p), buildings, luxuries, table, units: resisters ? 0 : Math.max (0, Math.min (units, g.policeLimit || 0)),
						luxurySteps: table ? LUXURY_STEPS[n] : n, sliderSteps: tdiv (luxury, rules.mood.luxuryPerFace),
						war: { level: g.warWeariness || 0, points, police, suffrage },
						drafted: per (x.drafted, rules.mood.draftTurns), hurried: per (x.hurried, rules.mood.hurryTurns), propaganda: x.propaganda, atWarHere };
					return atSize (r, size);
				};
				// The same steps with another number of citizens: only the war terms depend on it. declared: count the content
				// citizens for enemies that declared war
				const atSize = (r, size, declared = true) => {
					const w = r.war, ww = warWearinessCity (w.level, w.points, size, w.police, w.suffrage), sum = (f) => r.buildings.reduce ((s, y) => s + y[f], 0);
					const o = { ...r, warWeariness: ww.unhappy, declared: declared ? ww.bonus : 0 };
					o.C = o.units + o.declared + sum ('content');
					o.L = o.luxurySteps + o.sliderSteps - o.warWeariness - o.drafted - o.hurried - o.propaganda - o.atWarHere - sum ('unhappy');
					return o;
				};
				const byId = {}, score = { yours: 0, others: 0, yoursOf: 0, othersOf: 0 };
				for (const x of all) {
					if (leadOf[x.owner] === undefined || ! x.owner) continue;
					byId[x.id] = x; x.units = military[x.x + ',' + x.y] || 0;
					const s = sums (x, x.size, { gov: i32 (leadOf[x.owner] + 140), luxury: x.luxury + x.specialistLuxury, units: x.units, resisters: x.moods[3] });
					const m = moodsOf (x.moods[0] + x.moods[1] + x.moods[2], s.born, s.C, s.L), who = x.owner === player ? 'yours' : 'others';
					x.match = m.happy === x.moods[0] && m.content === x.moods[1] && m.unhappy === x.moods[2]; x.sums = s; x.predicted = m;
					score[who + 'Of']++; if (x.match) score[who]++;
				}
				// The most citizens your city holds without disorder (GOG 0x4BDFF0: happy < unhappy, checked once a turn) and
				// without specialists, resisters and the content citizens for enemies that declared war, which end with the war.
				// { size, sums (the steps at that size), withDeclared: the size with those }
				const most = (c, { gov = government, set, luxury = c.luxury } = {}) => {
					const x = byId[c.id]; if (! x) return null;
					const base = sums (x, 1, { gov, set, luxury: Math.max (0, luxury), units: x.units });
					const top = (declared) => {
						let best = { size: 0, sums: atSize (base, 1, declared) };
						for (let n = 1; n <= 100; n++) {
							const s = atSize (base, n, declared), m = moodsOf (n, s.born, s.C, s.L);
							if (m.unhappy > m.happy) break;
							best = { size: n, sums: s };
						}
						return best;
					};
					return { ...top (false), withDeclared: top (true).size };
				};
				// Your city as the save has it: its steps, whether the rule gives the stored moods, the game's cause shares in %
				const now = (c) => { const x = byId[c.id]; return x ? { sums: x.sums, match: x.match, causes: x.causes } : null; };
				result.mood = { most, now, score, cities: all };
				diag.push (`Moods: happy, content and unhappy citizens reproduced in ${score.yours}/${score.yoursOf} of your cities and ${score.others}/${score.othersOf} of the others`);
			}
			// Culture flip chance per turn, transcribed from the game (GOG 0x4B28D0, run for each city every turn). For each
			// other living civ k: P = its citizens in the city (twice for a citizen flagged at CTZN +8) + its tiles among the
			// 20 around the city minus 2, at most 10; x2 in disorder; x2 if k has more culture in the city than the owner;
			// x (k's culture + 1) / (owner's culture + 1), at most x4; /2 while celebrating; minus the military units in the
			// city (x DIFF +120). The city flips to k if random(D) < P, D = 2000 x distance to k's capital / distance to the
			// owner's capital, 500..8000 (2000 without capitals). Not counted: x1.4 the turn after the owner lost a city by
			// capture (Leader +5576, not in the LEAD record). A capital, or a city with flip immunity, never flips.
			result.flipsOn = cultureFlips;
			if (cultureFlips && result.tileOwnerAt && world) {
				const cityAt = {}; for (const off of findAll (b, 'CITY', gameOff)) if (i32 (off + 4) === 136) cityAt[i32 (off + 8)] = { x: i16 (off + 12), y: i16 (off + 14) };
				const dist = (a, c) => {
					let dx = Math.abs (a.x - c.x), dy = Math.abs (a.y - c.y);
					if (world.wrapX && dx > tdiv (world.width, 2)) dx = world.width - dx;
					if (world.wrapY && dy > tdiv (world.height, 2)) dy = world.height - dy;
					const mx = Math.max (dx, dy), mn = Math.min (dx, dy);
					return mx - tdiv (tdiv (dx + dy, 2) - mn + 1, 2);
				};
				const ring = []; for (let dx = -4; dx <= 4; dx++) for (let dy = -4; dy <= 4; dy++)
					if ((dx || dy) && Math.abs (dx) + Math.abs (dy) <= 4 && (dx + dy) % 2 === 0 && ! (Math.abs (dx) === 4 || Math.abs (dy) === 4)) ring.push ([dx, dy]);
				const military = {}; // units with attack or defence on each tile (GOG count_units_at, filter 4)
				for (const u of findAll (b, 'UNIT', gameOff)) if (i32 (u + 4) === 472) {
					const t = rules.units[i32 (u + 40)];
					if (t && (t.attack > 0 || t.defence > 0)) { const key = i32 (u + 12) + ',' + i32 (u + 16); military[key] = (military[key] || 0) + 1; }
				}
				const weight = (rules.difficulties[result.difficultyId] || {}).flipUnitWeight ?? 1;
				const ownCulture = cultureOf (mine), ownCap = cityAt[capitalId];
				for (const c of result.cities) {
					c.flip = { chance: 0, by: [], immune: c.flipImmunity > 0, capital: c.id === capitalId };
					if (c.flip.immune || c.flip.capital) continue;
					const units = (military[c.x + ',' + c.y] || 0) * weight;
					let stay = 1;
					for (const [kk, lo] of Object.entries (leadOf)) {
						const k = +kk; if (k <= 0 || k === player || ! ((remaining >>> k) & 1)) continue;
						const race = i32 (lo + 12), nat = c.nationalities[race] || 0, flagged = (c.flaggedNat || {})[race] || 0;
						let tiles = 0; for (const [dx, dy] of ring) if (result.tileOwnerAt (c.x + dx, c.y + dy) === k) tiles++;
						let P = Math.min (10, nat + flagged + Math.max (0, tiles - 2));
						if (P <= 0) continue;
						const parts = { citizens: nat + flagged, tiles };
						if (c.disorder) P *= 2;
						const moreCulture = c.cultureBy[k] > c.cultureBy[player]; if (moreCulture) P *= 2;
						const ck = cultureOf (lo);
						P = ck + 1 > 4 * (ownCulture + 1) ? 4 * P : tdiv (P * (ck + 1), ownCulture + 1);
						if (c.celebrating) P = tdiv (P, 2);
						P -= units;
						if (P <= 0) continue;
						let D = 2000; const kCap = cityAt[i32 (lo + 24)];
						if (ownCap && kCap) { const d1 = dist (c, ownCap); D = Math.max (500, Math.min (8000, d1 ? tdiv (2000 * dist (c, kCap), d1) : 8000)); }
						const chance = Math.min (1, P / D);
						stay *= 1 - chance;
						c.flip.by.push ({ id: k, P, D, chance, ...parts, moreCulture, culture: ck, units });
					}
					c.flip.chance = 1 - stay;
				}
				const atRisk = result.cities.filter ((c) => c.flip && c.flip.chance > 0);
				diag.push (`Culture flips (the game's rule, GOG 0x4B28D0; not checked against a flip): ${atRisk.length} of your cities can flip` +
					(atRisk.length ? `; highest ${Math.max (...atRisk.map ((c) => c.flip.chance * 100)).toFixed (2)}% a turn` : ''));
			}
			const myCult = culs.find ((c) => c > mine && (leads.indexOf (mine) + 1 >= leads.length || c < leads[leads.indexOf (mine) + 1]));
			result.myCulture = myCult ? { total: i32 (myCult + 12), perTurn: i32 (myCult + 16) } : null;
			const cityCulture = result.cities.reduce ((n, c) => n + c.culture, 0);
			{ const g = netGold (mine); diag.push (`Net gold per turn by the game's income rule: yours ${g.net} (cities ${g.cities} + ${g.received} received - ${g.paid} paid - ${g.upkeep} upkeep - ${g.units} units)`); }
			diag.push (`Players met: ${result.players.length}; city counts match ${cityOk}/${result.players.length}; ` +
			           `your culture last turn ${result.myCulture ? result.myCulture.perTurn : '?'} (sum of your cities: ${cityCulture})`);
		}
		if (result.knownTechs) {
			const building = result.cities.filter ((c) => c.buildType === 1 && rules.buildings[c.buildId]);
			const ok = building.filter ((c) => { const a = rules.buildings[c.buildId].requiredAdvance; return a < 0 || result.knownTechs.has (a); });
			diag.push (`Known techs: ${result.knownTechs.size} of ${rules.techs.length}; buildings in production need a known tech in ${ok.length}/${building.length} cities`);
			if (ok.length !== building.length) { result.knownTechs = null; diag.push ('Known techs don\'t fit this save; not used'); }
		}
		// Other civilizations' totals, for the History comparison. Their food, shields and research are cheaper by the AI
		// cost factor: the game difficulty's (DIFF +104) for an AI player, 10 for a human player. Verified in the GOG exe:
		// food box (Leader_get_food_cost_factor 0x5660E0), units (0x56A210), buildings (0x569FE0), techs (0x569C10, which
		// reads the tech's cost at TECH +68). Known techs per player: the same bits as the player's.
		result.civs = [];
		{
			const diffRow = rules && rules.difficulties[result.difficultyId];
			const techCount = (id) => {
				if (! result.knownTechs) return null;
				let n = 0; for (let k = 0; k < rules.techs.length; k++) if ((i32 (techStart + 4 * k) >>> id) & 1) n++;
				return n;
			};
			const raceOf = {};
			for (const o of findAll (b, 'LEAD', gameOff)) { const id = i32 (o + 8), r = i32 (o + 12); if (id > 0 && id < 32 && ! (id in raceOf)) raceOf[id] = r; }
			let cities = 0, checked = 0;
			for (const [k, t] of Object.entries (civTotals)) {
				const id = +k;
				if (id === 0 || id === player) continue; // 0: barbarians
				const race = raceOf[id], civ = rules && rules.civs[race];
				const human = ((humanBits >>> id) & 1) === 1;
				result.civs.push ({ id, name: civ ? civ.noun : `Player ${id}`, factor: human || ! diffRow ? 10 : diffRow.costFactor,
				                   totals: { ...t, techs: techCount (id) } });
				cities += t.cities; checked += t.checked;
			}
			result.difficultyName = diffRow ? diffRow.name : null;
			diag.push (`Other civilizations: ${result.civs.length} with cities, ${cities} cities; commerce, shields and food add up in ${checked}/${cities}` +
			           (diffRow ? `; AI cost factor ${diffRow.costFactor} (${diffRow.name}), yours 10` : ''));
		}

		// Your units (UNIT records, 472 bytes; OpenCiv3 Unit.cs: +28 owner, +32 nationality = civilization, +40 type) and their
		// gold support, transcribed from the game (GOG Leader_sum_unit_maintenance 0x55D310, get_unit_support_info 0x53A960):
		// units of another nationality and unit types that don't need support are free; the government gives free units per
		// town, city and metropolis; each further unit costs its gold per unit. Checked: the count matches LEAD +376.
		result.units = null; result.unitSupport = null;
		if (rules && rules.units.length) {
			const byType = {};
			let total = 0, free = 0;
			// Workers: own nationality and captured (another nationality), weighted by work rate
			const workers = { own: 0, captured: 0, ownRate: 0, capturedRate: 0 };
			result.myUnits = []; // [id (UNIT +8, unique), type] of each of your units, for losses between turns
			for (const o of findAll (b, 'UNIT', gameOff)) {
				if (i32 (o + 4) !== 472 || i32 (o + 28) !== player) continue;
				const t = rules.units[i32 (o + 40)];
				result.myUnits.push ([i32 (o + 8), i32 (o + 40)]);
				total++;
				byType[t ? t.name : '?'] = (byType[t ? t.name : '?'] || 0) + 1;
				if (i32 (o + 32) !== playerRace || ! (t && t.requiresSupport)) free++;
				if (t && t.worker) {
					const rate = t.workRate > 0 ? t.workRate : 1;
					if (i32 (o + 32) === playerRace) { workers.own++; workers.ownRate += rate; } else { workers.captured++; workers.capturedRate += rate; }
				}
			}
			// Work per turn (GOG 0x5B33C0) is x2 when the player knows any tech with the work-rate flag
			// (Leader_has_tech_with_flag 0x561480): one tech or several, the factor is 2
			workers.techs = result.knownTechs ? rules.techs.filter ((t, k) => t.doublesWorkRate && result.knownTechs.has (k)).map ((t) => t.name) : [];
			workers.techFactor = workers.techs.length ? 2 : 1;
			workers.flagTechs = rules.techs.filter ((t) => t.doublesWorkRate).map ((t) => t.name);
			result.workers = workers;
			const leadsAll = findAll (b, 'LEAD', gameOff).filter ((o) => i32 (o + 4) > 4300);
			const myLead = leadsAll.find ((o) => i32 (o + 8) === player);
			// Gold per turn from deals (GOG income 0x55DD50 adds, from every other player, its LEAD +3612 + 4 x your player
			// number; in memory the leader +3632 table). What you pay others: your own row (not on the tested save).
			result.goldDeals = { incoming: 0, outgoing: 0, from: [] };
			for (const o of leadsAll) {
				const id = i32 (o + 8);
				if (id <= 0 || id >= 32 || id === player) continue;
				const v = i32 (o + 3612 + 4 * player), name = (rules.civs[i32 (o + 12)] || {}).noun || `Player ${id}`;
				if (v > 0) { result.goldDeals.incoming += v; result.goldDeals.from.push (`${name} ${v}`); }
				if (myLead) { const w = i32 (myLead + 3612 + 4 * id); if (w > 0) result.goldDeals.outgoing += w; }
			}
			const leadCount = myLead ? i32 (myLead + 376) : null;
			result.units = { total, free, byType, leadCount };
			const classes = [0, 0, 0];
			for (const c of result.cities) classes[c.size > maxCity ? 2 : (c.size > maxTown ? 1 : 0)]++;
			result.unitSupport = (g) => {
				const gv = rules.governments[g];
				if (! gv || gv.freeUnits === undefined || gv.freeUnits < 0 || ! result.cities.length) return 0;
				const allowed = gv.freeUnits + classes[0] * gv.freePerSize[0] + classes[1] * gv.freePerSize[1] + classes[2] * gv.freePerSize[2];
				return Math.max (0, total - allowed - free) * gv.unitCost;
			};
			const list = Object.entries (byType).sort ((x, y) => y[1] - x[1]).map (([n, k]) => `${n} ${k}`).join (', ');
			diag.push (`Gold per turn from deals: +${result.goldDeals.incoming}${result.goldDeals.from.length ? ` (${result.goldDeals.from.join (', ')})` : ''}, paid: ${result.goldDeals.outgoing}`);
			diag.push (`Your units: ${total}${leadCount !== null ? ` (the game counts ${leadCount})` : ''}, ${free} free of support (other nationality or no support needed): ${list}. ` +
			           (rules.governments[government] ? `Unit support under ${rules.governments[government].name}: ${result.unitSupport (government)} gold` : ''));
		}

		const okFood = result.cities.filter ((c) => c.foodTiles - c.foodEaten === c.foodNet).length;
		diag.push (`Field check: food from tiles - food eaten = net food in ${okFood}/${result.cities.length} cities`);

		for (const c of result.cities) {
			c.corruptionPct = c.commerce > 0 ? Math.round (100 * c.corruption / c.commerce) : 0;
			c.wastePct = c.shields > 0 ? Math.round (100 * c.waste / c.shields) : 0;
		}

		diag.push (`City records: ${found} read, ${rejected} rejected as malformed; ${result.cities.length} are yours`);
		if (found !== result.numberOfCities)
			diag.push (`Note: the GAME section says ${result.numberOfCities} cities exist but ${found} records were found`);
		result.ok = result.cities.length > 0;
		return result;
	}
	return { parse, parseRulesFile, warWearinessCity };
})();
if (typeof module !== 'undefined') module.exports = Civ3Parse;
