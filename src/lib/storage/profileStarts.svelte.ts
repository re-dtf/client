import { persistedState } from './persisted.svelte';

/*
 * Где начинаются записи профиля: по этой дате сортировка «Сначала старые» открывается без поиска. Кэш: ошибиться
 * не страшно, дата всегда перепроверяется запросом.
 */

/** Старые записи вытесняются, чтобы кэш не рос бесконечно */
const LIMIT = 200;
const store = persistedState<[id: number, time: number][]>('redtf:cache:profile-starts', []);

export const profileStart = (id: number): number | undefined => store.value.find(([key]) => key === id)?.[1];

export function rememberProfileStart(id: number, time: number) {
	store.value = [...store.value.filter(([key]) => key !== id), [id, time] as [number, number]].slice(-LIMIT);
}
