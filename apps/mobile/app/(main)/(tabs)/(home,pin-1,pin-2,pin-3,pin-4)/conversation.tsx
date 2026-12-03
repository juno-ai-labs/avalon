import { useLocalSearchParams, useNavigation } from 'expo-router';
import { Conversation } from '../../../../App';

export default function ConversationRoute() {
  const { id, title, workspacePath } = useLocalSearchParams<{ id: string; title: string; workspacePath: string }>();
  return <Conversation params={{ id, title, workspacePath }} navigation={useNavigation()} />;
}
