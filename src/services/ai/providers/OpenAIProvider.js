import WebSocket from 'ws';
import { v4 as uuid } from 'uuid';
import { IAIProvider } from '../interfaces/IAIProvider.js';
import { logger } from '../../../config/config.js';

/**
 * OpenAI provider implementation
 * Adapts the OpenAI-specific API to the common IAIProvider interface
 */
export class OpenAIProvider extends IAIProvider {
  constructor(config) {
    super();
    this.config = config;
    this.connections = new Map(); // channelId -> { ws, handlers, state }
  }

  getProviderName() {
    return 'openai';
  }

  async startConversation(channelId, config) {
    try {
      const { systemPrompt, onAudioReceived, onTranscription, onFunctionCall } = config;
      
      if (!this.config.apiKey) {
        throw new Error('OpenAI API key is required');
      }

      const ws = new WebSocket(this.config.realtimeUrl, {
        headers: {
          'Authorization': `Bearer ${this.config.apiKey}`,
          'OpenAI-Beta': 'realtime=v1'
        }
      });

      const connectionState = {
        ws,
        onAudioReceived,
        onTranscription,
        onFunctionCall,
        isActive: false,
        retryCount: 0,
        maxRetries: 3
      };

      this.connections.set(channelId, connectionState);

      return new Promise((resolve, reject) => {
        ws.on('open', async () => {
          logger.info(`[OpenAI] WebSocket connected for channel ${channelId}`);
          
          try {
            // Configure session
            ws.send(JSON.stringify({
              type: 'session.update',
              session: {
                modalities: ['audio', 'text'],
                voice: 'sage',
                instructions: systemPrompt,
                input_audio_format: 'pcm16',
                output_audio_format: 'pcm16',
                input_audio_transcription: {
                  model: 'whisper-1',
                  language: 'en'
                },
                turn_detection: {
                  type: 'server_vad',
                  threshold: this.config.vadThreshold || 0.6,
                  prefix_padding_ms: this.config.vadPrefixPadding || 200,
                  silence_duration_ms: this.config.vadSilenceDuration || 600
                },
                temperature: 0.8,
                max_response_output_tokens: 4096,
                tools: this.getDefaultTools()
              }
            }));

            connectionState.isActive = true;
            resolve();
          } catch (error) {
            logger.error(`[OpenAI] Error setting up session for ${channelId}: ${error.message}`);
            reject(error);
          }
        });

        ws.on('message', (data) => {
          try {
            const response = JSON.parse(data.toString());
            this.handleMessage(channelId, response);
          } catch (error) {
            logger.error(`[OpenAI] Error parsing message for ${channelId}: ${error.message}`);
          }
        });

        ws.on('error', (error) => {
          logger.error(`[OpenAI] WebSocket error for ${channelId}: ${error.message}`);
          this.handleReconnect(channelId, reject);
        });

        ws.on('close', () => {
          logger.info(`[OpenAI] WebSocket closed for ${channelId}`);
          connectionState.isActive = false;
          this.connections.delete(channelId);
        });
      });
    } catch (error) {
      logger.error(`[OpenAI] Error starting conversation for ${channelId}: ${error.message}`);
      throw error;
    }
  }

  handleMessage(channelId, response) {
    const connection = this.connections.get(channelId);
    if (!connection) return;

    switch (response.type) {
      case 'response.audio.delta':
        if (response.delta && connection.onAudioReceived) {
          const audioBuffer = Buffer.from(response.delta, 'base64');
          connection.onAudioReceived(channelId, audioBuffer);
        }
        break;

      case 'response.audio_transcript.done':
        if (response.transcript && connection.onTranscription) {
          connection.onTranscription(channelId, 'assistant', response.transcript);
        }
        break;

      case 'conversation.item.input_audio_transcription.completed':
        if (response.transcript && connection.onTranscription) {
          connection.onTranscription(channelId, 'user', response.transcript);
        }
        break;

      case 'conversation.item.created':
        if (response.item.type === 'function_call' && connection.onFunctionCall) {
          connection.onFunctionCall(channelId, response.item);
        }
        break;

      default:
        // Ignore other message types
        break;
    }
  }

  async sendAudio(channelId, audioData) {
    const connection = this.connections.get(channelId);
    if (!connection || !connection.isActive) {
      throw new Error(`No active connection for channel ${channelId}`);
    }

    const base64Audio = audioData.toString('base64');
    connection.ws.send(JSON.stringify({
      type: 'input_audio_buffer.append',
      audio: base64Audio
    }));
  }

  async sendMessage(channelId, message) {
    const connection = this.connections.get(channelId);
    if (!connection || !connection.isActive) {
      throw new Error(`No active connection for channel ${channelId}`);
    }

    const itemId = uuid().replace(/-/g, '').substring(0, 32);
    connection.ws.send(JSON.stringify({
      type: 'conversation.item.create',
      item: {
        id: itemId,
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: message }]
      }
    }));

    connection.ws.send(JSON.stringify({
      type: 'response.create',
      response: {
        modalities: ['audio', 'text']
      }
    }));
  }

  async endConversation(channelId) {
    const connection = this.connections.get(channelId);
    if (connection && connection.ws) {
      connection.ws.close();
      this.connections.delete(channelId);
      logger.info(`[OpenAI] Conversation ended for channel ${channelId}`);
    }
  }

  isConnected(channelId) {
    const connection = this.connections.get(channelId);
    return connection.isActive && connection.ws.readyState === WebSocket.OPEN;
  }

  handleReconnect(channelId, reject) {
    const connection = this.connections.get(channelId);
    if (!connection) return;

    if (connection.retryCount < connection.maxRetries) {
      connection.retryCount++;
      logger.info(`[OpenAI] Retrying connection for ${channelId} (attempt ${connection.retryCount})`);
      setTimeout(() => {
        this.startConversation(channelId, {
          systemPrompt: connection.systemPrompt,
          onAudioReceived: connection.onAudioReceived,
          onTranscription: connection.onTranscription,
          onFunctionCall: connection.onFunctionCall
        }).catch(reject);
      }, 1000);
    } else {
      reject(new Error(`Failed to connect after ${connection.maxRetries} attempts`));
    }
  }

  /**
   * Returns the default tools for OpenAI
   */
  getDefaultTools() {
    return this.config.tools || [{
      type: 'function',
      name: 'check_available_times',
      description: 'Search available times in Google Calendar for today and tomorrow',
      parameters: {
        type: 'object',
        properties: {},
        required: []
      }
    }, {
      type: 'function',
      name: 'schedule_appointment',
      description: 'Schedule an appointment in Google Calendar. Use this function when the customer confirms a specific time for the appointment.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Meeting date in format YYYY-MM-DD (ex: 2025-10-01)' },
          time: { type: 'string', description: 'Meeting time in format HH:MM (ex: 19:00)' },
          email: { type: 'string', description: 'Email of the customer for confirmation' }
        },
        required: ['date', 'time', 'email']
      }
    }, {
      type: 'function',
      name: 'schedule_callback',
      description: 'Schedule a callback for another time',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Callback date (YYYY-MM-DD)' },
          time: { type: 'string', description: 'Callback time (HH:MM)' },
          phone: { type: 'string', description: 'Lead phone' },
          email: { type: 'string', description: 'Lead email' }
        },
        required: ['date', 'time', 'phone', 'email']
      }
    }];
  }
}
