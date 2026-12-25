import Svg, { Circle, Defs, LinearGradient, Path, Stop, G } from 'react-native-svg';
export function LaunchArt({ size }: { size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 120 120" accessible={false}>
      <Defs>
        <LinearGradient id="wing" x1="0" y1="0" x2="1" y2="1">
          <Stop stopColor="#A4FFF0" />
          <Stop offset="1" stopColor="#15CFB9" />
        </LinearGradient>
        <LinearGradient id="shell" x1="0" y1="0" x2=".9" y2="1">
          <Stop stopColor="#FFFFFF" />
          <Stop offset=".55" stopColor="#ECF9FF" />
          <Stop offset="1" stopColor="#80C7FF" />
        </LinearGradient>
      </Defs>
      <Circle cx="60" cy="60" r="50" fill="#73C6FF" opacity=".14" />
      <Circle
        cx="60"
        cy="60"
        r="43"
        fill="none"
        stroke="#70D8FF"
        strokeWidth="1"
        strokeDasharray="3 5"
        opacity=".56"
      />
      <Path d="M10 103 Q45 102 59 77" fill="none" stroke="#2DE0CB" strokeWidth="6" strokeLinecap="round" />
      <G transform="rotate(37 60 60)">
        <Path d="M49 80 Q46 96 60 111 Q74 96 71 80Z" fill="#FFB33A" />
        <Path d="M54 82 Q53 91 60 100 Q67 91 66 82Z" fill="#FFF5AC" />
        <Path d="M43 53Q24 59 26 87L47 76 M77 53Q96 59 94 87L73 76" fill="url(#wing)" />
        <Path d="M47 76L50 86H70L73 76" fill="#6DAAFF" />
        <Path d="M60 5Q26 37 46 79H74Q94 37 60 5Z" fill="url(#shell)" />
        <Path d="M60 5Q51 14 46 26Q60 31 74 26Q69 14 60 5Z" fill="url(#wing)" />
        <Circle cx="60" cy="47" r="13" fill="#A7CFF8" />
        <Circle cx="60" cy="47" r="10" fill="#2253B5" />
        <Circle cx="57" cy="44" r="4" fill="#8CECF9" />
        <Path d="M60 65L64 85L60 91L56 85Z" fill="#15C7B1" />
      </G>
      <Path fill="#FFE48F" d="M26 14L29 23L38 26L29 29L26 38L23 29L14 26L23 23Z" />
      <Path fill="#AEFFF6" d="M101 73L103 80L110 82L103 84L101 91L99 84L92 82L99 80Z" />
      <Circle cx="76" cy="106" r="2" fill="white" />
      <Circle cx="49" cy="10" r="2" fill="#5CFAE6" />
    </Svg>
  );
}
