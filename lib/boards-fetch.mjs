// Reads the owners' Project boards from GitHub for the Work page (#52), live: every open board
// in board order, plus the open PRs labelled needs-owner or hold, as the rows lib/boards.mjs groups.
// Nothing stores them; lib/data.ts `board_items()` calls this, cached about 30 s.

import { board_item_row, needs_owner_pr_row } from './boards.mjs';
import { SANDBOX_REPO } from './replay.mjs';

/** Whether a row is the replay sandbox's (#106): replays never show in Work. */
export const is_sandbox_row = row =>
    String(row?.repo ?? '').toLowerCase() === SANDBOX_REPO.toLowerCase();

export const BOARDS_QUERY = `
query($login: String!) {
  repositoryOwner(login: $login) {
    ... on ProjectV2Owner { projectsV2(first: 50) { nodes { number title closed } } }
  }
}`;

export const BOARD_ITEMS_QUERY = `
query($login: String!, $number: Int!, $cursor: String) {
  repositoryOwner(login: $login) {
    ... on ProjectV2Owner {
      projectV2(number: $number) {
        items(first: 100, after: $cursor, orderBy: { field: POSITION, direction: ASC }) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id updatedAt
            fieldValueByName(name: "Status") {
              ... on ProjectV2ItemFieldSingleSelectValue { name }
            }
            content {
              __typename
              ... on Issue {
                number title state url closedAt updatedAt
                repository { nameWithOwner }
                labels(first: 20) { nodes { name } }
                assignees(first: 5) { nodes { login } }
                closedByPullRequestsReferences(first: 5, includeClosedPrs: true) {
                  nodes { number state }
                }
              }
              ... on PullRequest {
                number title state url closedAt updatedAt
                repository { nameWithOwner }
                labels(first: 20) { nodes { name } }
                assignees(first: 5) { nodes { login } }
              }
              ... on DraftIssue { title updatedAt }
            }
          }
        }
      }
    }
  }
}`;

export const NEEDS_OWNER_QUERY = `
query($q: String!) {
  search(type: ISSUE, query: $q, first: 100) {
    nodes {
      ... on PullRequest {
        number title url updatedAt
        repository { nameWithOwner }
        labels(first: 20) { nodes { name } }
      }
    }
  }
}`;

/**
 * Every open board of `owners` (each in board order) and their open PRs labelled needs-owner
 * or hold, as `board_item_row` / `needs_owner_pr_row` rows. Throws on a GitHub error, and when the token
 * can't read an owner's boards (it needs `read:project`).
 * @param {{ graphql: (query: string, variables: object) => Promise<any> }} gh
 * @param {string[]} owners logins
 */
export async function fetch_board_items(gh, owners) {
    const rows = [];
    for (const login of owners) {
        const data = await gh.graphql(BOARDS_QUERY, { login });
        if (!data?.repositoryOwner?.projectsV2) {
            throw new Error(`can't read ${login}'s boards (the token needs read:project)`);
        }
        const boards = data.repositoryOwner.projectsV2.nodes.filter(b => b && !b.closed);
        for (const board of boards) {
            let cursor = null;
            let position = 0;
            do {
                const page = await gh.graphql(BOARD_ITEMS_QUERY, {
                    login,
                    number: board.number,
                    cursor
                });
                const items = page.repositoryOwner.projectV2.items;
                for (const node of items.nodes) {
                    if (node) rows.push(board_item_row(board, node, position++));
                }
                cursor = items.pageInfo.hasNextPage ? items.pageInfo.endCursor : null;
            } while (cursor);
        }
        // a comma in label: is GitHub search's OR (#65: held PRs wait on the owner too)
        const q = `is:pr is:open label:needs-owner,hold user:${login} archived:false`;
        const prs = (await gh.graphql(NEEDS_OWNER_QUERY, { q })).search.nodes.filter(
            n => n?.number
        );
        rows.push(...prs.map(needs_owner_pr_row));
    }
    return rows.filter(row => !is_sandbox_row(row));
}

/**
 * Why a read of the boards failed, for the Work page's card: 'invokedb' when InvokeDB failed
 * (#154: no answer, a 5xx, a timeout; `invokedb_error` marks its errors), 'rate_limit' when
 * GitHub said so, 'access' for a token that can't read the boards, else 'error' (GitHub).
 * @param {unknown} error
 * @returns {'invokedb' | 'rate_limit' | 'access' | 'error'}
 */
export function boards_error_kind(error) {
    if (/** @type {any} */ (error)?.service === 'invokedb') return 'invokedb';
    const msg = String(/** @type {any} */ (error)?.message ?? error).toLowerCase();
    if (/rate.?limit/.test(msg)) return 'rate_limit';
    if (/read:project|http 401|bad credentials|insufficient_scopes/.test(msg)) return 'access';
    return 'error';
}
