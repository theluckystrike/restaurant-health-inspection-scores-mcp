// Tool registry shared by the stdio and Worker entries.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { InputError, REPO, SITE, cityCoverage, inspectionHistory, recentFailures, searchRestaurants } from './core.js';
import type { FetchText } from './types.js';

export const VERSION = '1.0.0';

export const META = {
  alias: 'restaurant-inspections',
  metaDescription: 'MCP server for restaurant health inspection scores: the latest health inspection grade, score, result and violations for restaurants in New York City, Chicago, Austin and Boston, inspection history, and recent failed inspections and closures, read live from city open data.',
  intro: 'Restaurant health inspection grades, scores, violations and closures for AI assistants, read live from the New York City, Chicago, Austin and Boston open data portals.',
};

export const TOOL_INFO = [
  { name: 'restaurant_inspection_search', blurb: 'Find a restaurant by name (optionally city, ZIP or street) and get its latest health inspection: NYC letter grade and score, Chicago pass/fail, Austin score, Boston result.' },
  { name: 'restaurant_inspection_history', blurb: 'One establishment\'s inspection record: violations cited at the latest inspection, past inspections, failures and closures in the last 3 years.' },
  { name: 'restaurant_inspection_failures', blurb: 'Recent failed inspections and Health Department closures in a city, NYC borough or ZIP code.' },
  { name: 'restaurant_inspection_cities', blurb: 'Covered cities, how each one grades restaurants and the newest published inspection date.' },
];

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

function ok(data: Record<string, unknown> & { summary: string }) {
  return { content: [{ type: 'text' as const, text: `${data.summary}\n\n${JSON.stringify(data, null, 2)}` }], structuredContent: data };
}
function fail(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  return { isError: true, content: [{ type: 'text' as const, text: `${e instanceof InputError ? 'Error' : 'Upstream open data error'}: ${msg}` }] };
}
const wrap = <A>(fn: (a: A) => unknown) => async (a: A) => { try { return ok((await fn(a)) as any); } catch (e) { return fail(e); } };

const CITY = z.string().optional().describe('New York City (or Manhattan, Brooklyn, Queens, Bronx, Staten Island), Chicago, Austin or Boston (or a Boston neighborhood).');
const ZIP = z.union([z.string(), z.number()]).optional().describe('5-digit ZIP code in a covered city.');

export function createServer(fetchText: FetchText): McpServer {
  const server = new McpServer({ name: REPO, version: VERSION, websiteUrl: SITE } as any, {
    instructions:
      'Restaurant health inspection results read at call time from city open data: New York City (DOHMH letter grades and scores), Chicago (pass/fail), Austin (scores out of 100) and Boston (pass/fail with violation levels). ' +
      'A model cannot know a restaurant\'s latest inspection. Use restaurant_inspection_search to find a place and its latest result, restaurant_inspection_history for violations and past inspections, ' +
      'restaurant_inspection_failures for recent failures and closures in an area, and restaurant_inspection_cities for coverage and grading scales. Cities grade differently: NYC scores are points (lower is better), Austin scores are out of 100 (higher is better). ' +
      'Say that a result describes the day of the inspection and that a failure is often followed by a passing re-inspection.',
  });

  server.registerTool('restaurant_inspection_search', {
    title: 'Restaurant health inspection lookup',
    description:
      'Find restaurants and other food establishments by name and return each one\'s latest health inspection: in New York City the posted letter grade (A, B, C or pending) and the score in points, ' +
      'in Chicago Pass, Pass w/ Conditions or Fail, in Austin the score out of 100, in Boston the pass/fail result and open violations. Without a city or ZIP it searches all four cities. Returns the id for restaurant_inspection_history.',
    inputSchema: {
      name: z.string().min(2).describe('Restaurant name or part of it, e.g. "Katz\'s Delicatessen" or "Au Cheval".'),
      city: CITY,
      zip: ZIP,
      address: z.string().optional().describe('Street words to narrow a chain, e.g. "Houston" or "350 5th Ave".'),
      limit: z.number().int().min(1).max(25).optional().describe('How many establishments to return. Default 10.'),
    },
    annotations: { title: 'Restaurant inspection lookup', ...RO },
  }, wrap((a: any) => searchRestaurants(fetchText, a)));

  server.registerTool('restaurant_inspection_history', {
    title: 'Restaurant inspection history and violations',
    description:
      'Inspection record of one establishment by city and id (from restaurant_inspection_search), or by city and name: the latest inspection with every violation cited ' +
      '(NYC critical flags, Chicago inspector comments, Boston violation level * to *** and whether it was corrected), the current NYC letter grade, past inspections with scores or results, ' +
      'and how many inspections in the last 3 years failed or ended in a closure. Austin publishes scores only.',
    inputSchema: {
      city: CITY,
      zip: ZIP,
      id: z.union([z.string(), z.number()]).optional().describe('Establishment id from restaurant_inspection_search: NYC CAMIS, Chicago license number, Austin facility id or Boston license number.'),
      name: z.string().optional().describe('Name, used when no id is given; the best match is used and other matches are listed.'),
      address: z.string().optional().describe('Street words to pick one location of a chain when searching by name.'),
      inspections: z.number().int().min(1).max(25).optional().describe('How many past inspections to return. Default 8.'),
    },
    annotations: { title: 'Restaurant inspection history', ...RO },
  }, wrap((a: any) => inspectionHistory(fetchText, a)));

  server.registerTool('restaurant_inspection_failures', {
    title: 'Recent failed restaurant inspections and closures',
    description:
      'Recent failed health inspections in a city, NYC borough or ZIP code over the last N days up to the newest published inspection: New York City Health Department closures and scores of 28 points or more (C range), ' +
      'Chicago inspections with the result Fail, Austin scores under 70, Boston failed inspections and closures. Newest first, with each establishment\'s id.',
    inputSchema: {
      city: CITY,
      zip: ZIP,
      days: z.number().int().min(1).max(365).optional().describe('Window in days, ending at the newest published inspection. Default 30.'),
      limit: z.number().int().min(1).max(50).optional().describe('How many to list. Default 15.'),
    },
    annotations: { title: 'Recent failed inspections', ...RO },
  }, wrap((a: any) => recentFailures(fetchText, a)));

  server.registerTool('restaurant_inspection_cities', {
    title: 'Covered cities and grading scales',
    description:
      'The cities this server covers (New York City, Chicago, Austin, Boston), how each health department scores or grades an inspection, what detail its open data has, ' +
      'and the newest published inspection date in each dataset (read live).',
    inputSchema: {},
    annotations: { title: 'Covered cities', ...RO },
  }, wrap(() => cityCoverage(fetchText)));

  return server;
}
