type Company = {
  accountId: string;
  accountName: string;
  parentAccountId: string | null;
  arrVisibilityMasked: boolean;
  directArrUsd: number | null;
};
export function R26CompanyTree({
  payload,
}: {
  payload: Record<string, unknown>;
}) {
  const nodes = Array.isArray(payload.nodes)
    ? (payload.nodes as Company[])
    : [];
  const render = (parent: string | null, depth: number): React.ReactNode =>
    depth > 5
      ? null
      : nodes
          .filter((n) => n.parentAccountId === parent)
          .map((node) => (
            <details key={node.accountId} open={depth === 0}>
              <summary>
                {node.accountName}
                {!node.arrVisibilityMasked &&
                typeof node.directArrUsd === 'number'
                  ? ' · ' +
                    new Intl.NumberFormat('en-US', {
                      style: 'currency',
                      currency: 'USD',
                    }).format(node.directArrUsd)
                  : null}
              </summary>
              <div style={{ paddingInlineStart: 16 }}>
                {render(node.accountId, depth + 1)}
              </div>
            </details>
          ));
  return <div>{render(null, 0)}</div>;
}
