import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { setChatFilesOpener } from '../../lib/chat-files-signal';
import { setChatOpenHandler } from '../../lib/chat-open-signal';
import { openChatDrawer } from '../../lib/chat-drawer';
import {
  getChatNavHidden,
  setChatNavHidden,
  subscribeChatNavHidden,
} from '../../lib/chat-chrome';
import { Text } from '../../components/Text';
import { Markdown } from '../../components/Markdown';
import { AgentBadge, Btn, Chip, Sheet, useToast } from '../../components/ui';
import { ConversationsButton } from '../../components/ConversationsDrawer';
import { extractArtifacts, fileBaseName } from '../../lib/artifacts';
import { downloadArtifactToFile, uploadFileFromUri } from '../../lib/file-transfer';
import { markChatSeen } from '../../lib/chat-seen';
import { readChatHistory, readSessionCache, writeChatHistory, writeSessionCache } from '../../lib/session-cache';
import * as Clipboard from 'expo-clipboard';
import { prettySessionTitle, timeAgo } from '../../lib/format';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import { File, Paths } from 'expo-file-system';
import type {
  AgentSession,
  ChatMessage,
  ChatPermissionRequest,
  ChatRunView,
  ModelOption,
  SessionModelInfo,
} from '../../lib/types';
import { useApp } from '../../lib/store';
import { monoFont, radius, space, type Palette } from '../../lib/theme';

/** 终端皮肤配色：跟随应用明暗主题切换，暗色接近终端，浅色换成浅灰底 + 深色字。 */
type TermPalette = {
  bg: string;
  panel: string;
  panel2: string;
  tabBar: string;
  tabActive: string;
  border: string;
  border2: string;
  text: string;
  textBright: string;
  text2: string;
  text3: string;
  green: string;
  amber: string;
  red: string;
  blue: string;
  composer: string;
  placeholder: string;
  onGreen: string;
  userBg: string;
  userBorder: string;
  agentLine: string;
  codeBg: string;
};

const TERM_DARK: TermPalette = {
  bg: '#0c0c0c',
  panel: '#131313',
  panel2: '#1a1a1a',
  tabBar: '#1f1f1f',
  tabActive: '#2b2b2b',
  border: '#262626',
  border2: '#363636',
  text: '#d9d9d9',
  textBright: '#f2f2f2',
  text2: '#a9a9a9',
  text3: '#767676',
  green: '#7ee787',
  amber: '#e3b341',
  red: '#ff7b72',
  blue: '#79c0ff',
  composer: '#101010',
  placeholder: '#5c5c5c',
  onGreen: '#0b1a0f',
  userBg: 'rgba(126,231,135,0.07)',
  userBorder: 'rgba(126,231,135,0.28)',
  agentLine: 'rgba(255,255,255,0.10)',
  codeBg: '#0b0c0d',
};

const TERM_LIGHT: TermPalette = {
  bg: '#f6f7f9',
  panel: '#eef0f3',
  panel2: '#e6e9ee',
  tabBar: '#e8ebef',
