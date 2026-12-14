import API from '../../api.js';
import useChannelsStore from '../../store/channels.jsx';
import defaultLogo from '../../images/logo.png';
import { formatSeasonEpisode } from '../guideUtils.js';
import { buildLiveStreamUrl } from '../components/FloatingVideoUtils.js';

export const removeRecording = (id) => {
  // Optimistically remove immediately from UI
  try {
    useChannelsStore.getState().removeRecording(id);
  } catch (error) {
    console.error('Failed to optimistically remove recording', error);
  }
  // Fire-and-forget server delete; websocket will keep others in sync
  API.deleteRecording(id).catch(() => {
    // On failure, fallback to refetch to restore state
    try {
      useChannelsStore.getState().fetchRecordings();
    } catch (error) {
      console.error('Failed to refresh recordings after delete', error);
    }
  });
};

/**
 * Resolve the channel logo cache URL from either a full channel object
 * (has logo.cache_url) or a summary object (has logo_id integer).
 */
export const getChannelLogoUrl = (channel) => {
  if (!channel) return null;
  let url = channel.logo_id
    ? `/api/channels/logos/${channel.logo_id}/cache/`
    : channel.logo?.cache_url || null;
  if (
    url &&
    url.startsWith('/') &&
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    import.meta.env.DEV
  ) {
    url = `${window.location.protocol}//${window.location.hostname}:5656${url}`;
  }
  return url;
};

export const getPosterUrl = (posterLogoId, customProperties, posterUrl) => {
  let purl = posterLogoId
    ? `/api/channels/logos/${posterLogoId}/cache/`
    : customProperties?.poster_url || posterUrl || null;
  if (
    purl &&
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    import.meta.env.DEV &&
    purl.startsWith('/')
  ) {
    purl = `${window.location.protocol}//${window.location.hostname}:5656${purl}`;
  }
  return purl || defaultLogo;
};

export const getShowVideoUrl = (channel, env_mode) => {
  let url = `/proxy/ts/stream/${channel.uuid}`;
  if (env_mode === 'dev') {
    url = `${window.location.protocol}//${window.location.hostname}:5656${url}`;
  }
  return buildLiveStreamUrl(url);
};

export const runComSkip = async (recording) => {
  await API.runComskip(recording.id);
};

export const processRecording = async (recording, options) => {
  return await API.processRecording(recording.id, options);
};

export const deleteRecordingClip = async (recordingId, clipId) => {
  return await API.deleteRecordingClip(recordingId, clipId);
};

export const getClipUrl = (clip, env_mode) => {
  let fileUrl = clip?.file_url;
  if (fileUrl && env_mode === 'dev' && fileUrl.startsWith('/')) {
    fileUrl = `${window.location.protocol}//${window.location.hostname}:5656${fileUrl}`;
  }
  return fileUrl;
};

export const formatClipDuration = (seconds) => {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  }
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
};

export const formatClipSize = (bytes) => {
  const b = Number(bytes) || 0;
  if (b <= 0) return '';
  if (b >= 1024 * 1024 * 1024) {
    return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  return `${Math.round(b / (1024 * 1024))} MB`;
};

export const getRecordingProgressInfo = (customProps) => {
  const job = customProps?.processing_job;
  const comskip = customProps?.comskip;
  const jobRunning = job && job.status === 'running';
  const comskipRunning = comskip && comskip.status === 'running';
  if (!jobRunning && !comskipRunning) return null;

  const percentRaw = jobRunning ? job.percent : comskip.progress;
  const percent = Number.isFinite(Number(percentRaw))
    ? Math.max(0, Math.min(100, Math.round(Number(percentRaw))))
    : 0;
  const stage = (jobRunning ? job.stage : comskip.stage) || 'processing';
  const detail = (jobRunning ? job.detail : comskip.detail) || '';
  const stageLabels = {
    probing: 'Preparing video',
    analyzing_ads: 'Analyzing commercials',
    detecting_breaks: 'Detecting halftime & breaks',
    cutting: 'Cutting segments',
    merging: 'Merging segments',
    processing: 'Processing',
  };
  return {
    percent,
    stage,
    label: detail || stageLabels[stage] || 'Processing',
  };
};

export const deleteRecordingById = async (recordingId) => {
  await API.deleteRecording(recordingId);
};

export const stopRecordingById = async (recordingId) => {
  await API.stopRecording(recordingId);
};

export const extendRecordingById = async (recordingId, extraMinutes) => {
  await API.extendRecording(recordingId, extraMinutes);
};

export const deleteSeriesAndRule = async (seriesInfo) => {
  const { tvg_id, title, epg_source_id } = seriesInfo;
  try {
    await API.bulkRemoveSeriesRecordings({
      tvg_id: tvg_id || '',
      title,
      scope: 'title',
      ...(epg_source_id ? { epg_source_id } : {}),
    });
  } catch (error) {
    console.error('Failed to remove series recordings', error);
  }
  try {
    await API.deleteSeriesRule(tvg_id, title, epg_source_id);
  } catch (error) {
    console.error('Failed to delete series rule', error);
  }
};

export const getRecordingUrl = (customProps, env_mode) => {
  let fileUrl = customProps?.file_url || customProps?.output_file_url;
  if (fileUrl && env_mode === 'dev' && fileUrl.startsWith('/')) {
    fileUrl = `${window.location.protocol}//${window.location.hostname}:5656${fileUrl}`;
  }
  return fileUrl;
};

export const getSeasonLabel = (season, episode, onscreen) => {
  if (season != null && episode != null)
    return formatSeasonEpisode(season, episode);
  return onscreen || null;
};

export const getSeriesInfo = (customProps) => {
  const cp = customProps || {};
  const pr = cp.program || {};
  const info = { tvg_id: pr.tvg_id, title: pr.title };
  if (pr.epg_source_id != null && pr.epg_source_id !== '') {
    info.epg_source_id = pr.epg_source_id;
  }
  return info;
};
