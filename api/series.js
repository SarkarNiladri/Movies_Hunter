import axios from 'axios';
import https from 'https';

// Same connection settings as api/movies.js
function createAgent() {
  return new https.Agent({
    family: 4,
    keepAlive: false,
    timeout: 15000,
    maxSockets: 1,
    maxFreeSockets: 0,
  });
}

async function fetchWithRetry(url, retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await axios.get(url, {
        httpsAgent: createAgent(),
        timeout: 15000,
        headers: { 'Connection': 'close', 'Accept': 'application/json' }
      });
    } catch (error) {
      if (attempt === retries || !['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EPIPE'].includes(error.code)) throw error;
      await new Promise(resolve => setTimeout(resolve, 500 * attempt));
    }
  }
}

const BASE = 'https://api.themoviedb.org/3';

// Builds the TMDb URL for a list of TV series based on the query params.
export function buildSeriesUrl(query, apiKey) {
  const { genre, year, language, category, page, search } = query;
  const key = `api_key=${encodeURIComponent(apiKey)}`;
  const pageParam = page ? `&page=${encodeURIComponent(page)}` : '';

  if (search && search.trim() !== '') {
    return `${BASE}/search/tv?${key}&language=en-US&query=${encodeURIComponent(search)}&page=${encodeURIComponent(page || 1)}&include_adult=false`;
  }

  if (category === 'airing_today') {
    return `${BASE}/tv/airing_today?${key}&language=en-US${pageParam}`;
  }
  if (category === 'on_the_air') {
    return `${BASE}/tv/on_the_air?${key}&language=en-US${pageParam}`;
  }

  // Default / top_rated / popular go through discover so the filters apply.
  let sort = 'vote_average.desc';
  let minVotes = 200;

  if (category === 'popular') {
    sort = 'popularity.desc';
    minVotes = 0;
  }

  // Smaller industries have fewer votes, so lower the threshold per language.
  if (language) minVotes = 10;

  let url = `${BASE}/discover/tv?${key}&language=en-US&sort_by=${sort}&include_null_first_air_dates=false`;
  if (minVotes > 0) url += `&vote_count.gte=${minVotes}`;
  if (genre) url += `&with_genres=${encodeURIComponent(genre)}`;
  if (year) url += `&first_air_date_year=${encodeURIComponent(year)}`;
  if (language) url += `&with_original_language=${encodeURIComponent(language)}`;
  url += pageParam;
  return url;
}

// Picks the fields the cards need from a tv/{id} details response.
export function pickDetails(details) {
  return {
    number_of_seasons: details.number_of_seasons ?? null,
    number_of_episodes: details.number_of_episodes ?? null,
    status: details.status || null,
  };
}

// Adds seasons / episodes / status to each result. A failed details call
// leaves that series without the extra fields instead of failing the page.
export async function enrichResults(results, apiKey, fetcher = fetchWithRetry) {
  const settled = await Promise.allSettled(
    results.map(show =>
      fetcher(`${BASE}/tv/${encodeURIComponent(show.id)}?api_key=${encodeURIComponent(apiKey)}&language=en-US`, 2)
    )
  );
  return results.map((show, i) => {
    const r = settled[i];
    return r.status === 'fulfilled' && r.value && r.value.data
      ? { ...show, ...pickDetails(r.value.data) }
      : show;
  });
}

export default async function handler(req, res) {
  const TMDB_API_KEY = process.env.TMDB_API_KEY;
  if (!TMDB_API_KEY) return res.status(500).json({ error: 'Missing TMDB_API_KEY' });

  const { id, details } = req.query;

  try {
    // Single series details: /api/series?id=1399
    if (id !== undefined) {
      if (!/^\d+$/.test(String(id))) return res.status(400).json({ error: 'Invalid id' });
      const response = await fetchWithRetry(`${BASE}/tv/${id}?api_key=${encodeURIComponent(TMDB_API_KEY)}&language=en-US`);
      return res.status(200).json(response.data);
    }

    const response = await fetchWithRetry(buildSeriesUrl(req.query, TMDB_API_KEY));
    const data = response.data || {};

    // Seasons/episodes are only on the details endpoint; add them unless ?details=0
    if (details !== '0' && Array.isArray(data.results) && data.results.length > 0) {
      data.results = await enrichResults(data.results, TMDB_API_KEY);
    }

    res.status(200).json(data);
  } catch (error) {
    console.error("Final failure:", error.code || error.message);
    const status = error.response && error.response.status === 404 ? 404 : 500;
    res.status(status).json({ error: `Network error: ${error.code || error.message}` });
  }
}
