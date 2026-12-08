import { ImageResponse } from 'next/og';

export const alt = 'Salesnergy — sales, operations and finance';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function OpenGraphImage() {
  return new ImageResponse(
    <div
      style={{
        display: 'flex',
        width: '100%',
        height: '100%',
        background: '#151e29',
        color: '#fffaf1',
        padding: '74px 90px',
        flexDirection: 'column',
        justifyContent: 'space-between',
      }}
    >
      <div style={{ display: 'flex', color: '#ffc060', fontSize: 36 }}>Salesnergy.</div>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          fontSize: 82,
          fontWeight: 700,
          letterSpacing: '-3px',
        }}
      >
        <span>One workspace.</span>
        <span>From quote to cash.</span>
      </div>
      <div style={{ display: 'flex', color: '#c0c7ce', fontSize: 30 }}>
        Sales, operations and finance for Pakistani businesses
      </div>
    </div>,
    size,
  );
}
