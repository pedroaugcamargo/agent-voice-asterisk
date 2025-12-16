import dotenv from 'dotenv';
import winston from 'winston';
import os from 'os';
import chalk from 'chalk';

dotenv.config();

function getContainerIPv4Address() {
  try {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      for (const net of interfaces[name] || []) {
        if (net && net.family === 'IPv4' && !net.internal) {
          return net.address;
        }
      }
    }
  } catch {}
  return '127.0.0.1';
}

// Define configuration object
const config = {
  ARI_URL: process.env.ARI_URL,
  ARI_USER: process.env.ARI_USERNAME,
  ARI_PASS: process.env.ARI_PASSWORD,
  ARI_APP: process.env.ARI_APP || 'agent_voice_asterisk',
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  REALTIME_URL: process.env.REALTIME_URL || (process.env.REALTIME_MODEL ? `wss://api.openai.com/v1/realtime?model=${process.env.REALTIME_MODEL}` : undefined),
  REALTIME_MODEL: process.env.REALTIME_MODEL,
  RTP_PORT_START: process.env.RTP_PORT_START ? parseInt(process.env.RTP_PORT_START) : undefined,
  RTP_BIND_ADDR: process.env.RTP_BIND_ADDR,
  // If RTP_EXTERNAL_HOST=auto in .env, use the container IPv4 address (overlay)
  RTP_EXTERNAL_HOST: process.env.RTP_EXTERNAL_HOST === 'auto'
    ? getContainerIPv4Address()
    : process.env.RTP_EXTERNAL_HOST,
  MAX_CONCURRENT_CALLS: process.env.MAX_CONCURRENT_CALLS ? parseInt(process.env.MAX_CONCURRENT_CALLS) : undefined,
  VAD_THRESHOLD: process.env.VAD_THRESHOLD ? parseFloat(process.env.VAD_THRESHOLD) : undefined,
  VAD_PREFIX_PADDING_MS: process.env.VAD_PREFIX_PADDING_MS ? Number(process.env.VAD_PREFIX_PADDING_MS) : undefined,
  VAD_SILENCE_DURATION_MS: process.env.VAD_SILENCE_DURATION_MS ? Number(process.env.VAD_SILENCE_DURATION_MS) : undefined,
  LOG_LEVEL: process.env.LOG_LEVEL,
  SYSTEM_PROMPT: process.env.SYSTEM_PROMPT,
  INITIAL_MESSAGE: process.env.INITIAL_MESSAGE,
  SILENCE_PADDING_MS: process.env.SILENCE_PADDING_MS ? parseInt(process.env.SILENCE_PADDING_MS) : undefined,
  CALL_DURATION_LIMIT_SECONDS: process.env.CALL_DURATION_LIMIT_SECONDS ? parseInt(process.env.CALL_DURATION_LIMIT_SECONDS) : undefined,
  OPENAI_VOICE: process.env.OPENAI_VOICE,
  TRANSCRIPTION_MODEL: process.env.TRANSCRIPTION_MODEL,
  TRANSCRIPTION_LANGUAGE: process.env.TRANSCRIPTION_LANGUAGE,
  OUTBOUND_TRUNK: process.env.OUTBOUND_TRUNK,
  // Background sound settings
  BACKGROUND_OFFICE_SOUND: process.env.BACKGROUND_OFFICE_SOUND === 'true',
  BACKGROUND_SOUND_VOLUME: process.env.BACKGROUND_SOUND_VOLUME ? parseFloat(process.env.BACKGROUND_SOUND_VOLUME) : undefined,
  BACKGROUND_SOUND_FILE: process.env.BACKGROUND_SOUND_FILE,
};

// Debug log for loaded configuration
console.log('Configuration loaded:', {
  ARI_URL: config.ARI_URL,
  ARI_USER: config.ARI_USER,
  ARI_PASS: config.ARI_PASS ? 'set' : 'not set',
  OPENAI_API_KEY: config.OPENAI_API_KEY ? 'set' : 'not set',
  LOG_LEVEL: config.LOG_LEVEL,
  RTP_BIND_ADDR: config.RTP_BIND_ADDR,
  RTP_EXTERNAL_HOST: config.RTP_EXTERNAL_HOST,
  RTP_PORT_START: config.RTP_PORT_START
});

// Logger configuration
let sentEventCounter = 0;
let receivedEventCounter = -1;
const logger = winston.createLogger({
  level: config.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.printf(({ timestamp, level, message }) => {
      const [origin] = message.split(' ', 1);
      let counter;
      let coloredMessage;
      if (origin === '[Client]') {
        counter = `C-${sentEventCounter.toString().padStart(4, '0')}`;
        sentEventCounter++;
        coloredMessage = chalk.cyanBright(message);
      } else if (origin === '[OpenAI]') {
        counter = `O-${receivedEventCounter.toString().padStart(4, '0')}`;
        receivedEventCounter++;
        coloredMessage = chalk.yellowBright(message);
      } else {
        counter = 'N/A';
        coloredMessage = chalk.gray(message);
      }
      return `${counter} | ${timestamp} [${level.toUpperCase()}] ${coloredMessage}`;
    })
  ),
  transports: [
    new winston.transports.Console()
  ]
});

// Validate critical configurations
if (!config.SYSTEM_PROMPT || config.SYSTEM_PROMPT.trim() === '') {
  logger.error('SYSTEM_PROMPT is missing or empty');
  process.exit(1);
}
logger.info('SYSTEM_PROMPT loaded from .env');

if (config.CALL_DURATION_LIMIT_SECONDS !== undefined && config.CALL_DURATION_LIMIT_SECONDS < 0) {
  logger.error('CALL_DURATION_LIMIT_SECONDS cannot be negative in .env');
  process.exit(1);
}
if (config.CALL_DURATION_LIMIT_SECONDS !== undefined) {
  logger.info(`CALL_DURATION_LIMIT_SECONDS set to ${config.CALL_DURATION_LIMIT_SECONDS} seconds`);
}

const logClient = (msg, level = 'info') => logger[level](`[Client] ${msg}`);
const logOpenAI = (msg, level = 'info') => logger[level](`[OpenAI] ${msg}`);

export {
  config,
  logger,
  logClient,
  logOpenAI
};
