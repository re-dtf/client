import { describe, expect, it, vi } from 'vitest';
import { createOldestPager } from './oldestPosts';
import type { Post } from './types';

const DAY = 86400;
const START = 1_600_000_000;

const post = (id: number, date: number) => ({ id, createdAt: new Date(date * 1000).toISOString() }) as Post;

/** Сервер: до 12 самых новых постов старше `time` */
const server = (posts: Post[]) =>
	vi.fn(async (time: number) =>
		posts
			.filter((p) => Date.parse(p.createdAt) / 1000 < time)
			.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
			.slice(0, 12)
	);

async function readAll(pager: ReturnType<typeof createOldestPager>) {
	const ids: number[] = [];
	for (let more = true; more; ) {
		const page = await pager.next();
		ids.push(...page.items.map((p) => p.id));
		more = page.hasMore;
	}
	return ids;
}

describe('createOldestPager', () => {
	// Долгое молчание после регистрации, всплеск по посту в минуту и редкие посты дальше
	const posts = [
		...Array.from({ length: 40 }, (_, i) => post(i + 1, START + 200 * DAY + i * 60)),
		...Array.from({ length: 30 }, (_, i) => post(i + 41, START + 300 * DAY + i * 9 * DAY))
	];
	const expected = posts.map((p) => p.id);

	it('отдаёт все посты по порядку и без повторов', async () => {
		const before = server(posts);
		const onSearch = vi.fn();
		expect(await readAll(createOldestPager({ before, created: START, onSearch }))).toEqual(expected);
		expect(onSearch).toHaveBeenCalled();
		expect(before.mock.calls.length).toBeLessThan(40);
	});

	it('с запомненным началом обходится без поиска, даже если появились посты старше', async () => {
		let hint = 0;
		await createOldestPager({ before: server(posts), created: START, onStart: (time) => (hint = time) }).next();

		const before = server(posts);
		const first = await createOldestPager({ before, created: START, hint }).next();
		expect(first.items.map((p) => p.id)).toEqual(expected.slice(0, 12));
		expect(before).toHaveBeenCalledTimes(2);

		const older = [post(100, START + 5 * DAY), ...posts];
		expect(await readAll(createOldestPager({ before: server(older), created: START, hint }))).toEqual([100, ...expected]);
	});

	it('короткий и пустой профиль', async () => {
		expect(await readAll(createOldestPager({ before: server(posts.slice(0, 3)), created: START }))).toEqual([1, 2, 3]);
		expect(await readAll(createOldestPager({ before: server([]), created: START }))).toEqual([]);
	});
});
