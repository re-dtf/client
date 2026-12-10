/*
 * Посты профиля от старых к новым. Сервер отдаёт только от новых к старым, зато курсор по дате можно задать самому:
 * `before(t)` — до дюжины самых новых постов старше `t`. Начало профиля ищется делением диапазона дат пополам,
 * дальше идём вперёд окнами и переворачиваем найденное. Даты здесь — секунды.
 */
import type { Post } from './types';

/** Сколько постов в полном ответе сервера: меньше — значит старше них ничего нет */
const SERVER_PAGE = 12;
/** Нижняя граница порции ближе к нижней границе поиска — дешевле сразу проверить, есть ли что-то старше */
const CHECK_RANGE = 30 * 86400;
const MAX_REQUESTS = 80;

export interface OldestPager {
	/** Следующие посты по возрастанию даты. После `stop` возвращает пустую порцию */
	next(): Promise<{ items: Post[]; hasMore: boolean }>;
	stop(): void;
}

export function createOldestPager({
	before,
	created,
	hint,
	onStart,
	onSearch
}: {
	before: (time: number) => Promise<Post[]>;
	/** Регистрация профиля: раньше неё посты не ищем */
	created: number;
	/** Дата из `onStart` прошлого раза: с ней начало находится без поиска */
	hint?: number;
	onStart?: (hint: number) => void;
	/** Идёт поиск начала: какую дату проверяем сейчас */
	onSearch?: (time: number) => void;
}): OldestPager {
	const now = Math.floor(Date.now() / 1000) + 60;
	/** Отрезки дат [from, to), посты внутри которых известны все. `from === 0` — от самого начала */
	let blocks: { from: number; to: number }[] = [];
	const found = new Map<number, { post: Post; date: number }>();
	const shown = new Set<number>();
	let span = 0;
	let checked = false;
	let confirm = false;
	let started = false;
	let stopped = false;

	const known = () => (blocks[0]?.from === 0 ? blocks[0].to : 0);
	const ready = () => [...found.values()].filter((p) => p.date < known() && !shown.has(p.post.id)).sort((a, b) => a.date - b.date);

	function add(from: number, to: number) {
		const merged: typeof blocks = [];
		for (const block of [...blocks, { from, to }].sort((a, b) => a.from - b.from)) {
			const last = merged.at(-1);
			// Встык не склеиваем: посты с той же секундой, что и `from`, могли не войти в порцию
			if (last && (block.from === 0 || block.from < last.to)) last.to = Math.max(last.to, block.to);
			else merged.push({ ...block });
		}
		blocks = merged;
	}

	/** Дата для следующего запроса */
	function probe(): number {
		const lo = known();
		const next = blocks.find((block) => block.from > lo);
		const hi = next ? next.from + 1 : now;
		if (!started) {
			// Запомненная дата: первым запросом берём её, вторым убеждаемся, что старше ничего не появилось
			if (hint) {
				const time = hint;
				hint = undefined;
				confirm = true;
				return time;
			}
			const low = Math.max(lo, created);
			if (confirm || hi <= low + 1 || (!checked && hi - low < CHECK_RANGE)) {
				// Без постов выше «проверить» значит запросить самые новые: так заканчивается поиск в пустом профиле
				checked = true;
				confirm = false;
				return hi;
			}
			checked = false;
			return Math.floor((low + hi) / 2);
		}
		return Math.min(hi, lo + Math.max(1, span));
	}

	async function request(time: number) {
		const lo = known();
		const items = await before(time);
		const dates = items.map((post) => Math.floor(Date.parse(post.createdAt) / 1000));
		items.forEach((post, i) => found.set(post.id, { post, date: dates[i] }));
		let from = items.length < SERVER_PAGE ? 0 : Math.min(...dates);
		// Дюжина постов в одну секунду: уже окно не бывает, принимаем как есть
		if (time - lo <= 1) from = Math.min(from, lo);
		add(from, time);

		if (!started) {
			const first = [...found.values()].filter((p) => p.date < known()).map((p) => p.date);
			if (!first.length) return;
			started = true;
			// Первое окно — по плотности последней порции, а без неё — неделя
			const dense = dates.length > 1 ? Math.max(...dates) - Math.min(...dates) : 7 * 86400;
			span = Math.max(3600, dense);
		} else if (from <= lo) {
			if (dates.filter((date) => date >= lo).length < 8) span *= 2;
		} else {
			span = Math.floor((time - lo) / 4);
		}
	}

	let hintSent = false;

	return {
		async next() {
			for (let count = 0; ready().length < SERVER_PAGE && known() < now; count++) {
				if (count >= MAX_REQUESTS) throw new Error('Не удалось найти старые посты');
				if (stopped) return { items: [], hasMore: false };
				const time = probe();
				if (!started) onSearch?.(time);
				await request(time);
			}
			if (stopped) return { items: [], hasMore: false };

			const page = ready().slice(0, SERVER_PAGE);
			for (const p of page) shown.add(p.post.id);
			// Запоминаем дату чуть позже первой дюжины: в следующий раз один запрос покажет её, второй — что старше нет
			if (!hintSent && page.length) {
				hintSent = true;
				onStart?.(page.at(-1)!.date + 1);
			}
			return { items: page.map((p) => p.post), hasMore: ready().length > 0 || known() < now };
		},
		stop() {
			stopped = true;
		}
	};
}
