ALTER TABLE public.zalo_message_templates ADD PRIMARY KEY(id);
CREATE TRIGGER trg_autofill_org_zalo BEFORE INSERT ON public.zalo_message_templates
  FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_zalo();
INSERT INTO public.zalo_message_templates(id,user_id,organization_id,title,body,category,color,is_active,sort_order,zns_template_id,variables)
 VALUES('@10','@3','@1','Báo tiền phòng 101','Private body','Nhắc lịch','#00ccdd',true,78,NULL,'{}'),
       ('@11','@2','@1','Báo tiền phòng 1010','Private body 2',NULL,NULL,false,79,NULL,'{}'),
       ('@12','@2','@9','Báo tiền phòng 101 khác','Foreign body',NULL,NULL,true,0,NULL,'{}'),
       ('@13','@2','@1','Báo tiền phòng 101 ZNS','Private ZNS',NULL,NULL,false,0,'zns-1','{}'),
       ('@14','@2','@1','Báo tiền phòng 101 biến','Private variables',NULL,NULL,true,0,NULL,'{"test":1}');
