---
title: Fetch Server Data Through TanStack Query
impact: MEDIUM-HIGH
impactDescription: automatic deduplication, caching and revalidation
tags: client, tanstack-query, deduplication, data-fetching
---

## Fetch Server Data Through TanStack Query

Server data goes through TanStack Query, never `useEffect` + `useState`. Components that ask for the same query key share one request and one cache entry.

**Incorrect (each instance fetches; no cache, no retry, races on unmount):**

```tsx
function MemberList({ tenantId }: { tenantId: string }) {
  const [members, setMembers] = useState<Member[]>([])
  useEffect(() => {
    api.GET('/tenants/{id}/members', { params: { path: { id: tenantId } } })
      .then(r => setMembers(r.data?.data ?? []))
  }, [tenantId])
}
```

**Correct (one request for every instance with the same key):**

```tsx
const membersQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ['tenants', tenantId, 'members'],
    queryFn: () => getMembers(tenantId),
  })

function MemberList({ tenantId }: { tenantId: string }) {
  const { data: members } = useQuery(membersQuery(tenantId))
}
```

Define query options once (`queryOptions`) and reuse them in components, route loaders (`queryClient.ensureQueryData`) and invalidation, so the key never drifts. Keys start with the tenant (`['tenants', tenantId, …]`) so switching workspace never shows another workspace's cache.

**Data that rarely changes** (current user, workspace settings): raise `staleTime` instead of refetching on every mount.

**Mutations:**

```tsx
const queryClient = useQueryClient()
const rename = useMutation({
  mutationFn: renameProject,
  onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tenants', tenantId, 'projects'] }),
})
```

Reference: [TanStack Query: query options](https://tanstack.com/query/latest/docs/framework/react/guides/query-options)
