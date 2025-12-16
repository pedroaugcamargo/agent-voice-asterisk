import { logger } from '../../config/config.js';
import { sessionMap } from '../../utils/state.js';

import fs from 'fs';
import path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

logger.info('Loading recordingService.js module');

// Cache of active recordings
const activeRecordings = new Map(); // channelId -> { callRecordingId, sessionUuid }

// Convert mu-law to MP3 using ffmpeg
async function convertUlawToMp3(ulawFilePath, mp3FilePath) {
  try {
    const command = `ffmpeg -f mulaw -ar 8000 -ac 1 -i "${ulawFilePath}" -acodec mp3 -ab 128k -ar 44100 "${mp3FilePath}" -y`;
    
    logger.info(`[RECORDING] Converting mu-law to MP3: ${ulawFilePath} -> ${mp3FilePath}`);
    
    await execAsync(command);
    
    if (fs.existsSync(mp3FilePath)) {
      const mp3Buffer = fs.readFileSync(mp3FilePath);
      logger.info(`[RECORDING] MP3 conversion successful: ${mp3Buffer.length} bytes`);
      return mp3Buffer;
    } else {
      throw new Error('MP3 file not created');
    }
    
  } catch (error) {
    logger.error(`[RECORDING] Error converting mu-law to MP3: ${error.message}`);
    return null;
  }
}

// Start recording in the database
async function startCallRecording(channelId, audioFilePath, audioFileName) {
  try {
    const session = sessionMap.get(channelId);
    if (!session) {
      logger.error(`[RECORDING] No session found for channel ${channelId}`);
      return null;
    }
    const accountId = session.accountId || session.contaId || session.conta_id;
    const customerId = session.customerId || session.clienteId || session.cliente_id;

    // Store recording info (database removed)
    const recordingInfo = {
      channelId,
      sessionUuid: session.uuid,
      phoneNumber: session.phoneNumber,
      audioFilePath,
      audioFileName,
      startTime: new Date(),
      status: 'active',
      contaId: accountId,
      clienteId: customerId
    };

    // Store in cache
    activeRecordings.set(channelId, {
      ...recordingInfo,
      sessionUuid: session.uuid
    });

    logger.info(`[RECORDING] Recording started for ${channelId}: ${audioFileName}`);
    return recordingInfo;

  } catch (error) {
    logger.error(`[RECORDING] Error starting call recording for ${channelId}: ${error.message}`);
    return null;
  }
}

// Finish recording in the database and upload to S3
async function endCallRecording(channelId, durationMs) {
  try {
    const recording = activeRecordings.get(channelId);
    if (!recording) {
      logger.warn(`[RECORDING] No active recording found for channel ${channelId}`);
      return null;
    }

    const session = sessionMap.get(channelId);
    if (!session) {
      logger.error(`[RECORDING] No session found for channel ${channelId}`);
      return null;
    }

    // Get recording info from cache (database removed)
    const callRecording = recording;
    if (!callRecording) {
      logger.error(`[RECORDING] Call recording not found in cache for ${channelId}`);
      return null;
    }

    // Database and S3 upload disabled - keeping local file only
    logger.info(`[RECORDING] Recording saved locally: ${callRecording.audioFilePath}`);
    logger.info(`[RECORDING] Duration: ${durationMs}ms for ${channelId}`);

    // Remove from cache
    activeRecordings.delete(channelId);

    return callRecording;

  } catch (error) {
    logger.error(`[RECORDING] Error ending call recording for ${channelId}: ${error.message}`);
    return null;
  }
}

// Database removed - Activities table not available
async function saveCallToActivities(channelId, callRecording, session) {
  logger.info(`[RECORDING] Activities table disabled - call info for ${channelId} saved locally only`);
  return null;
}

// Database removed - Transcriptions saved in memory only
async function saveTranscriptionToDatabase(channelId, role, text, timestamp) {
  logger.debug(`[RECORDING] Transcription for ${channelId} (${role}): ${text.substring(0, 50)}...`);
  return null;
}

// Database removed - all functions disabled
async function getCallRecordingsBySession(sessionUuid) {
  logger.info(`[RECORDING] Database disabled`);
  return [];
}

async function getTranscriptionsByRecording(callRecordingId) {
  logger.info(`[RECORDING] Database disabled`);
  return [];
}

async function getTranscriptionsByChannel(channelId) {
  logger.info(`[RECORDING] Database disabled`);
  return [];
}

async function cleanupOldRecordings(daysOld = 30) {
  logger.info(`[RECORDING] Database disabled`);
  return 0;
}

async function getRecordingStats() {
  logger.info(`[RECORDING] Database disabled`);
  return [];
}

// Process native Asterisk recording (database disabled - local file only)
async function processAsteriskRecording(channelId, recordingFilePath) {
  try {
    logger.info(`[RECORDING] Processing Asterisk native recording for ${channelId}: ${recordingFilePath}`);
    
    // Verify the file exists
    if (!fs.existsSync(recordingFilePath)) {
      logger.error(`[RECORDING] File not found: ${recordingFilePath}`);
      return null;
    }

    logger.info(`[RECORDING] Recording saved locally: ${recordingFilePath}`);
    return { audioFilePath: recordingFilePath };

  } catch (error) {
    logger.error(`[RECORDING] Error processing Asterisk recording for ${channelId}: ${error.message}`);
    return null;
  }
}

export {
  startCallRecording,
  endCallRecording,
  saveTranscriptionToDatabase,
  getCallRecordingsBySession,
  getTranscriptionsByRecording,
  getTranscriptionsByChannel,
  cleanupOldRecordings,
  getRecordingStats,
  processAsteriskRecording,
  saveCallToActivities
};
