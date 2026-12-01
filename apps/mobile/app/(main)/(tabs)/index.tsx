import { CanvasScreen, useTabScreenProps } from '../../../App';

/** Home: the canvas dashboard and the page every other tab talks through. */
export default function HomeRoute() {
  return <CanvasScreen {...useTabScreenProps()} canvasId="Home" />;
}
