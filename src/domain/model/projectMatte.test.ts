import { expect, it } from 'vitest';
import { createDefaultProject, createDefaultStyle, parseProject } from '../model';

it('uses neutral matte only for newly created projects without a saved style', () => {
  const source = { duration:5, sourceFrame:{width:1920,height:1080},
    media:{screen:'media/screen.mp4'},inputLogRef:'events.jsonl' };
  const existing = createDefaultStyle();
  expect(existing.background.type).toBe('gradient');
  expect(createDefaultProject(source).style.background).toEqual({type:'solid',color:'#262421'});
  const older = createDefaultProject({ ...source, style:existing });
  const opened = parseProject(JSON.parse(JSON.stringify(older)));
  expect(opened.ok && opened.project.style.background).toEqual(existing.background);
  expect(older.style.background).not.toBe(existing.background);
});
