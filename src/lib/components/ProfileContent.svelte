<script lang="ts">
	import type { CursorData, Post, Profile, ProfileListItem, ProfilePostSorting as Sorting, SearchSorting } from '$lib/api/types';
	import { api } from '$lib/api/index.svelte';
	import { appendUnique, postKey } from '$lib/api/utils';
	import Reveal from './Reveal.svelte';
	import ScreenBar from './ScreenBar.svelte';
	import NetworkErrorState from './NetworkErrorState.svelte';
	import ThemeLoader from '$lib/themes/ThemeLoader.svelte';
	import { onDestroy, untrack } from 'svelte';
	import { chunked } from '$lib/chunked';
	import type { OldestPager } from '$lib/api/oldestPosts';

	/*
	 * Данные профиля для темы: сам профиль, его посты (с подгрузкой) и списки подписчиков/подписок.
	 * Разметку рисует компонент темы Profile.
	 */
	let { profileId, onLoaded }: { profileId: number | string; onLoaded?: (name: string) => void } = $props();

	let lastLoadedId: number | string | undefined;
	let lastPostsId: number | undefined;
	let lastFeedKey: string | undefined;

	let profile = $state.raw<Profile>();
	let profileError = $state<unknown>();
	let resolvedProfileId = $derived(typeof profileId === 'number' ? profileId : profile?.id);

	function retryLoadProfile() {
		loadProfile(profileId);
	}

	let subscribersPromise = $state<Promise<ProfileListItem[]>>(Promise.resolve([]));
	let subscriptionsPromise = $state<Promise<ProfileListItem[]>>(Promise.resolve([]));

	const CHUNK_SIZE = 5;

	let sorting = $state<Sorting>('new');
	// Поиск по записям профиля: пока `query` не пуст, лента — выдача поиска
	let query = $state('');
	let searchSorting = $state<SearchSorting>('relevance');
	let allPosts: Post[] = [];
	let posts = $state.raw<Post[]>([]);
	let cursor: CursorData | undefined;
	let hasMore = $state(true);
	let loadingPosts = $state(false);
	let postsError = $state<string | null>(null);
	// Номер запроса — чтобы ответ старой сортировки не перетёр новую
	let requestId = 0;
	let inFlight: Promise<boolean> | undefined;

	// «Сначала старые» листает не курсором, а своим обходом дат
	let oldest: OldestPager | undefined;
	let postsProgress = $state<string | null>(null);
	const monthOf = new Intl.DateTimeFormat('ru', { month: 'long', year: 'numeric' });
	onDestroy(() => oldest?.stop());

	// Посты показываются порциями по кадрам, чтобы большая пачка не блокировала поток
	const chunks = chunked(
		() => allPosts.length,
		() => posts.length,
		(count) => (posts = allPosts.slice(0, count)),
		CHUNK_SIZE
	);
	onDestroy(chunks.stop);
	let revealed = false;
	let markRevealed: () => void;
	const untilRevealed = new Promise<void>((done) => (markRevealed = done));

	function loadPosts(reset = false): Promise<boolean> {
		const currentId = resolvedProfileId;
		if (currentId === undefined) return Promise.resolve(false);
		if (!reset) {
			if (inFlight) return inFlight;
			if (loadingPosts || !hasMore) return Promise.resolve(false);
		}
		const id = ++requestId;
		if (reset) {
			chunks.stop();
			allPosts = [];
			posts = [];
			cursor = undefined;
			hasMore = true;
			oldest?.stop();
			oldest = undefined;
			postsProgress = null;
		}
		loadingPosts = true;
		postsError = null;
		const run = (async () => {
			try {
				let items: Post[];
				if (!query && sorting === 'old') {
					oldest ??= api.oldestProfilePosts(currentId, profile?.createdAt, (time) => {
						if (id === requestId) postsProgress = `Поиск первого поста занимает некоторое время…\nПроверяю: ${monthOf.format(time * 1000)}`;
					});
					const page = await oldest.next();
					if (id !== requestId) return false;
					items = page.items;
					hasMore = page.hasMore;
					postsProgress = null;
				} else {
					const result = query
						? await api.searchPosts(query, searchSorting, { title: false, editorial: false, strict: false, authorId: currentId }, cursor)
						: await api.getProfilePosts(currentId, sorting === 'old' ? 'new' : sorting, cursor, profile?.isCommunity);
					if (id !== requestId) return false;
					items = result.items;
					hasMore = items.length > 0 && result.lastId != null;
					cursor = hasMore ? { lastId: result.lastId!, lastSortingValue: result.lastSortingValue ?? 0 } : undefined;
				}
				allPosts = appendUnique(allPosts, items, postKey);
				let promise = chunks.run();
				// Первая порция — сразу, остальные — после анимации появления профиля: карточки в её кадрах рвут движение
				if (!revealed && chunks.pending) {
					chunks.stop();
					promise = untilRevealed.then(() => (id === requestId ? chunks.run() : false));
				}
				loadingPosts = false;
				return await promise;
			} catch (e) {
				if (id === requestId) {
					postsError = (e as Error).message;
					postsProgress = null;
				}
				return false;
			} finally {
				if (id === requestId) loadingPosts = false;
			}
		})().finally(() => {
			if (inFlight === run) inFlight = undefined;
		});
		inFlight = run;
		return run;
	}

	function loadProfile(currentId: number | string) {
		lastLoadedId = currentId;
		query = '';

		profile = profileError = undefined;
		api.getProfile(currentId).then(
			(value) => {
				if (currentId !== lastLoadedId) return;
				profile = value;
				onLoaded?.(value.name);
			},
			(e) => {
				if (currentId !== lastLoadedId) return;
				profileError = e;
				onLoaded?.('Ошибка');
			}
		);
	}

	$effect(() => {
		const currentId = profileId;
		untrack(() => loadProfile(currentId));
	});

	$effect(() => {
		const currentId = resolvedProfileId;
		if (currentId === undefined) return;
		subscribersPromise = api.getProfileSubscribers(currentId).then((page) => page.items).catch(() => []);
		subscriptionsPromise = api.getProfileSubscriptions(currentId).catch(() => []);
	});

	$effect(() => {
		const currentId = resolvedProfileId;
		if (currentId === undefined) return;
		const feedKey = query ? `search\0${query}\0${searchSorting}` : sorting;
		if (currentId === lastPostsId && feedKey === lastFeedKey) return;
		lastPostsId = currentId;
		lastFeedKey = feedKey;
		untrack(() => loadPosts(true));
	});
</script>

<div class="profile-screen">
	<ScreenBar screen="profile" {profile} />
	<Reveal
		ready={profile !== undefined || profileError !== undefined}
		anim="contentIn"
		onreveal={() => {
			revealed = true;
			markRevealed();
		}}
	>
	{#if profile}
		{@const loaded = profile}
			<ThemeLoader
				componentName="Profile"
				profile={loaded}
				{posts}
				{sorting}
				{hasMore}
				{loadingPosts}
				{postsError}
				{postsProgress}
				{subscribersPromise}
				{subscriptionsPromise}
				onSortingChange={(value: Sorting) => (sorting = value)}
				onSearch={(text: string, order: SearchSorting) => {
					query = text;
					searchSorting = order;
				}}
				loadMore={() => loadPosts()}
				onProfileUpdate={(value: Profile) => (profile = value)}
			/>
	{:else}
		<NetworkErrorState error={profileError} title="Не удалось загрузить профиль" onretry={retryLoadProfile} />
	{/if}
	</Reveal>
</div>

<style>
	.profile-screen {
		width: 100%;
	}
</style>
