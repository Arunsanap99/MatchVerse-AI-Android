import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop, G } from 'react-native-svg';

export function CodeArt({ size }: { size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 120 120" accessible={false}>
      <Defs>
        <LinearGradient id="monitor" x1="0" y1="0" x2="1" y2="1">
          <Stop stopColor="#F7FCFF" />
          <Stop offset="1" stopColor="#7ACBFF" />
        </LinearGradient>
      </Defs>
      <Circle cx="60" cy="60" r="51" fill="#41DCCE" opacity=".18" />
      <G transform="rotate(-7 60 60)">
        <Rect x="14" y="25" width="92" height="66" rx="9" fill="url(#monitor)" />
        <Rect x="20" y="31" width="80" height="54" rx="5" fill="#122F63" />
        <Circle cx="27" cy="37" r="2.2" fill="#FFB952" />
        <Circle cx="34" cy="37" r="2.2" fill="#6FE9DF" />
        <Circle cx="41" cy="37" r="2.2" fill="#90BCFF" />
        <Path
          d="M43 52L32 62L43 72 M77 52L88 62L77 72"
          stroke="#6EF6DA"
          strokeWidth="5.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
        <Path d="M65 48L55 75" stroke="#FFF" strokeWidth="5" strokeLinecap="round" />
        <Path d="M6 89H114Q112 99 102 99H18Q8 99 6 89" fill="url(#monitor)" />
        <Path d="M48 89H72L69 93H51Z" fill="#5789D9" />
      </G>
      <Circle cx="94" cy="27" r="17" fill="#0BC4AA" stroke="#AEFFF0" strokeWidth="2" />
      <Path
        d="M86 27L92 33L102 21"
        stroke="white"
        strokeWidth="4.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        fill="none"
      />
      <Path d="M21 9L24 18L33 21L24 24L21 33L18 24L9 21L18 18Z" fill="#FFDA79" />
      <Path d="M95 91L97 97L103 99L97 101L95 107L93 101L87 99L93 97Z" fill="#AEFFF0" />
    </Svg>
  );
}
