/**
 * Compatibility adapter to keep the old interface
 * while using the new AIService internally
 *
 * This file allows gradual migration without breaking existing code
 */
import { AIService } from '../ai/AIService.js';
import { config, logger } from '../../config/config.js';
import { sipMap, cleanupPromises, sessionMap } from '../../utils/state.js';
import { streamAudio, rtpEvents } from '../rtp/rtp.js';
import { saveTranscriptionToDatabase } from '../recording/recordingService.js';
import { handleFunctionCall } from './functionHandlers.js';

// Singleton instance of the AI service
let aiServiceInstance = null;

// Transcription system (kept for compatibility)
const transcriptions = new Map();

/**
 * Initialize the AI service
 */
function getAIService() {
  if (!aiServiceInstance) {
    aiServiceInstance = new AIService();
  }
  return aiServiceInstance;
}

/**
 * Compatibility function: startOpenAIWebSocket
 * Keeps the old interface but uses the new service
 */
export async function startOpenAIWebSocket(channelId) {
  try {
    logger.info(`[OPENAI_ADAPTER] Starting WebSocket for channel ${channelId} (using new AIService)`);
    
    const channelData = sipMap.get(channelId);
    if (!channelData) {
      logger.error(`[OPENAI_ADAPTER] Channel ${channelId} not found in sipMap`);
      throw new Error(`Channel ${channelId} not found in sipMap`);
    }

    // Get custom prompt
    const session = sessionMap.get(channelId);
    const customPrompt = session.customPrompt || config.SYSTEM_PROMPT;

    // Configure RTP stream handler
    const rtpSource = channelData.rtpSource || { address: '127.0.0.1', port: 12000 };
    const streamHandler = await streamAudio(channelId, rtpSource);
    
    // Store streamHandler in channelData
    channelData.streamHandler = streamHandler;
    channelData.totalDeltaBytes = 0;
    sipMap.set(channelId, channelData);

    // Start conversation using the new service
    const aiService = getAIService();
    
    // Register function handler before starting conversation
    // The handler will be called automatically by AIService
    
    await aiService.startConversation(channelId, {
      systemPrompt: customPrompt,
      initialMessage: config.INITIAL_MESSAGE || 'Hi',
      onAudioReceived: (chId, audioBuffer) => {
        // Process audio received from AI
        const chData = sipMap.get(chId);
        if (chData && chData.streamHandler) {
          // Add silence padding to the first packet
          if (!chData.firstAudioReceived) {
            chData.firstAudioReceived = true;
            const silenceDurationMs = config.SILENCE_PADDING_MS || 100;
            const silencePackets = Math.ceil(silenceDurationMs / 20);
            const silenceBuffer = Buffer.alloc(silencePackets * 160, 0x7F);
            const packetBuffer = Buffer.concat([silenceBuffer, audioBuffer]);
            chData.streamHandler.sendRtpPacket(packetBuffer);
            logger.info(`[OPENAI_ADAPTER] Prepended ${silencePackets} silence packets for ${chId}`);
          } else {
            chData.streamHandler.sendRtpPacket(audioBuffer);
          }
          
          // Update totalDeltaBytes
          chData.totalDeltaBytes = (chData.totalDeltaBytes || 0) + audioBuffer.length;
          sipMap.set(chId, chData);
        }
      },
      onTranscription: async (chId, role, text) => {
        // Save transcription (already done by AIService, but kept for compatibility)
        saveTranscription(chId, role, text);
      },
      onFunctionCall: async (chId, functionCall) => {
        // Get provider WebSocket to pass to the handler
        const provider = aiService.provider;
        const connection = provider.connections.get(chId);
        if (connection && connection.ws) {
          await handleFunctionCall(functionCall, chId, connection.ws);
        }
      }
    });

    // Store WebSocket in channelData for compatibility
    const provider = aiService.provider;
    const connection = provider.connections.get(channelId);
    if (connection && connection.ws) {
      channelData.ws = connection.ws;
      channelData.wsClosed = false;
      sipMap.set(channelId, channelData);
    }

    logger.info(`[OPENAI_ADAPTER] WebSocket started successfully for channel ${channelId}`);
  } catch (error) {
    logger.error(`[OPENAI_ADAPTER] Error starting WebSocket for ${channelId}: ${error.message}`);
    throw error;
  }
}

/**
 * Compatibility function: saveTranscription
 */
export function saveTranscription(channelId, role, text, timestamp = new Date()) {
  try {
    if (!transcriptions.has(channelId)) {
      transcriptions.set(channelId, {
        userTranscripts: [],
        assistantTranscripts: [],
        startTime: timestamp,
        callRecordingId: null
      });
    }
    
    const transcription = transcriptions.get(channelId);
    const entry = {
      text,
      timestamp,
      role
    };
    
    if (role === 'user') {
      transcription.userTranscripts.push(entry);
    } else {
      transcription.assistantTranscripts.push(entry);
    }
    
    logger.info(`[TRANSCRIPTION] Saved ${role} transcription for ${channelId}: ${text.substring(0, 50)}...`);
    
    // Save in the database
    saveTranscriptionToDatabase(channelId, role, text, timestamp);
    
    // Update consolidated transcription
    updateCallRecordingTranscription(channelId);
    
  } catch (error) {
    logger.error(`[TRANSCRIPTION] Error saving transcription for ${channelId}: ${error.message}`);
  }
}

/**
 * Compatibility function: getTranscriptions
 */
export function getTranscriptions(channelId) {
  return transcriptions.get(channelId) || { userTranscripts: [], assistantTranscripts: [], startTime: new Date() };
}

/**
 * Compatibility function: clearTranscriptions
 */
export function clearTranscriptions(channelId) {
  transcriptions.delete(channelId);
  logger.info(`[TRANSCRIPTION] Cleared transcriptions for ${channelId}`);
}

/**
 * Compatibility function: getTranscriptionFromDatabase
 */
export async function getTranscriptionFromDatabase(channelId) {
  try {
    const CallRecording = (await import('../../../database/models/CallRecording.js')).default;
    const callRecording = await CallRecording.findOne({
      where: { channelId },
      order: [['createdAt', 'DESC']]
    });

    if (callRecording) {
      return {
        transcriptionFull: callRecording.transcriptionFull,
        transcriptionUser: callRecording.transcriptionUser,
        transcriptionAssistant: callRecording.transcriptionAssistant,
        transcriptionCount: callRecording.transcriptionCount,
        transcriptionUpdatedAt: callRecording.transcriptionUpdatedAt
      };
    }
    return null;
  } catch (error) {
    logger.error(`[TRANSCRIPTION] Error getting transcription from database for ${channelId}: ${error.message}`);
    return null;
  }
}

/**
 * Compatibility function: updateCallRecordingTranscription
 */
async function updateCallRecordingTranscription(channelId) {
  try {
    const transcription = transcriptions.get(channelId);
    if (!transcription) {
      return;
    }

    const CallRecording = (await import('../../../database/models/CallRecording.js')).default;
    const callRecording = await CallRecording.findOne({
      where: { 
        channelId,
        status: 'active'
      }
    });

    if (!callRecording) {
      logger.warn(`[TRANSCRIPTION] No active call recording found for ${channelId}`);
      return;
    }

    const userTexts = transcription.userTranscripts.map(t => t.text).join(' ');
    const assistantTexts = transcription.assistantTranscripts.map(t => t.text).join(' ');
    
    let fullTranscription = '';
    const allTranscripts = [
      ...transcription.userTranscripts.map(t => ({ ...t, role: 'user' })),
      ...transcription.assistantTranscripts.map(t => ({ ...t, role: 'assistant' }))
    ].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

    allTranscripts.forEach(t => {
      const role = t.role === 'user' ? 'Client' : 'Assistant';
      const time = new Date(t.timestamp).toLocaleTimeString('en-US');
      fullTranscription += `[${time}] ${role}: ${t.text}\n`;
    });

    await callRecording.update({
      transcriptionFull: fullTranscription,
      transcriptionUser: userTexts,
      transcriptionAssistant: assistantTexts,
      transcriptionCount: transcription.userTranscripts.length + transcription.assistantTranscripts.length,
      transcriptionUpdatedAt: new Date()
    });

    transcription.callRecordingId = callRecording.id;
    transcriptions.set(channelId, transcription);

    logger.info(`[TRANSCRIPTION] Updated call recording transcription for ${channelId}: ${callRecording.id}`);

  } catch (error) {
    logger.error(`[TRANSCRIPTION] Error updating call recording transcription for ${channelId}: ${error.message}`);
  }
}
