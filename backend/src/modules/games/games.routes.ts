import { GamesResponse, TodayChallengeQuery, TodayChallengeResponse } from '@wordplay/schemas';
import { Router } from 'express';
import { sendJson } from '../../http/respond.ts';
import type { GamesService } from './games.service.ts';

/** Backend PRD §5.3 read paths. Mounted under `/v1`. Sessions are optional here. */
export function gamesRouter(service: GamesService): Router {
  const router = Router();

  router.get('/games', async (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=60');
    sendJson(res, GamesResponse, { games: await service.catalogue() });
  });

  router.get('/challenges/today', async (req, res) => {
    const query = TodayChallengeQuery.parse(req.query);
    // Per-player `played` flag and answer-adjacent data: never cache (LOOPHOLES L12).
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(
      res,
      TodayChallengeResponse,
      await service.today({ ...query, playerId: req.auth?.playerId }),
    );
  });

  return router;
}
